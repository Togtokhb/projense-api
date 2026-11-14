import { FastifyInstance } from 'fastify'
import { Language, inLanguage } from '../../shared/language'
import { Types } from 'mongoose'
import { metricsInWindow } from '../metrics/metric-window'
import { DETECTORS } from './detectors'
import { DetectorContext } from './detectors/detector.types'
import { Insight } from './insight.model'
import { InsightCandidate, SEVERITY_RANK } from './insight.types'

export interface DetectOptions {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  at?: Date;
  syncRunId?: Types.ObjectId;
}

export interface DetectResult {
  opened: number;
  continued: number;
  resolved: number;
}

/** A week of days, compared with the week before it. */
const WINDOW_DAYS = 7
/** Findings raised in one run; the rest wait, so a report stays readable. */
const MAX_NEW_PER_RUN = 5

/**
 * Finds what is worth telling someone, and keeps track of what they have
 * already been told.
 *
 * A finding that is still true tomorrow is not raised again — it is the same
 * finding, a day older. One that has stopped being true is closed. That is what
 * turns a set of rules into something a person can read every morning without
 * learning to ignore it.
 */
export async function detectInsights (
  fastify: FastifyInstance,
  options: DetectOptions
): Promise<DetectResult> {
  const at = options.at ?? new Date()
  const scope = { orgId: options.orgId, projectId: options.projectId }

  const project = await fastify.models.Project.findOne({ _id: scope.projectId, orgId: scope.orgId })
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const context = await buildContext(fastify, scope, at)
  const candidates = DETECTORS.flatMap((detector) => detector.detect(context))

  return applyLifecycle(fastify, scope, candidates, at, options.syncRunId)
}

async function buildContext (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  at: Date
): Promise<DetectorContext> {
  const recentFrom = new Date(at.getTime() - WINDOW_DAYS * 86_400_000)
  const previousFrom = new Date(at.getTime() - 2 * WINDOW_DAYS * 86_400_000)

  const snapshots = fastify.models.MetricSnapshot
  const [recent, previous, health] = await Promise.all([
    metricsInWindow(snapshots, scope, { from: recentFrom, to: at }),
    metricsInWindow(snapshots, scope, { from: previousFrom, to: recentFrom }),
    fastify.models.HealthEvaluation.findOne(scope).sort({ periodStart: -1 })
  ])

  return {
    recent,
    previous,
    health: health
      ? {
          status: health.status,
          previousStatus: health.previousStatus,
          changed: health.changed,
          signals: health.signals
        }
      : null
  }
}

/**
 * Opens what is new, keeps what is still true, closes what has stopped being
 * true.
 */
async function applyLifecycle (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  candidates: InsightCandidate[],
  at: Date,
  syncRunId?: Types.ObjectId
): Promise<DetectResult> {
  const open = await fastify.models.Insight.find({ ...scope, status: 'open' })
  const openByKey = new Map(open.map((insight) => [insight.dedupKey, insight]))
  const candidateKeys = new Set(candidates.map((candidate) => candidate.dedupKey))

  const stale = open.filter((insight) => !candidateKeys.has(insight.dedupKey))
  if (stale.length > 0) {
    await fastify.models.Insight.updateMany(
      { _id: { $in: stale.map((insight) => insight._id) } },
      { $set: { status: 'resolved', resolvedAt: at } }
    )
  }

  const continuing = candidates.filter((candidate) => openByKey.has(candidate.dedupKey))
  for (const candidate of continuing) {
    const existing = openByKey.get(candidate.dedupKey)!
    await fastify.models.Insight.updateOne(
      { _id: existing._id },
      {
        // The wording follows the latest numbers, but the finding keeps the day
        // it was first seen: "waiting since Monday" is the useful part.
        $set: {
          severity: candidate.severity,
          title: candidate.title,
          body: candidate.body,
          suggestedAction: candidate.suggestedAction,
          evidence: candidate.evidence,
          lastSeenAt: at,
          syncRunId
        },
        $inc: { occurrences: 1 }
      }
    )
  }

  const fresh = candidates
    .filter((candidate) => !openByKey.has(candidate.dedupKey))
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])

  // Anything beyond the cap is not lost: it is raised by the next run, once the
  // more serious findings have been read.
  const raised = fresh.slice(0, MAX_NEW_PER_RUN)

  if (raised.length > 0) {
    await fastify.models.Insight.insertMany(raised.map((candidate) => ({
      ...scope,
      ...candidate,
      status: 'open',
      detectedAt: at,
      lastSeenAt: at,
      occurrences: 1,
      syncRunId
    })))
  }

  return { opened: raised.length, continued: continuing.length, resolved: stale.length }
}

/**
 * Restated from the route's schema rather than derived from it, because the
 * severity there is a closed set this function only ever passes through. Every
 * field the schema accepts has to appear here too, or it is silently dropped
 * on the way in.
 */
export interface ListInsightsQuery {
  status?: 'open' | 'resolved';
  severity?: string;
  limit?: number;
  offset?: number;
  /** Which language the findings are read in. See `LanguageQuery`. */
  language?: Language;
}

export async function listInsights (
  fastify: FastifyInstance,
  orgId: string,
  projectId: string,
  query: ListInsightsQuery
) {
  if (!Types.ObjectId.isValid(projectId)) throw fastify.httpErrors.notFound('Project not found')

  const project = await fastify.models.Project.exists({ _id: projectId, orgId })
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const filter: Record<string, unknown> = { orgId, projectId }
  if (query.status) filter.status = query.status
  if (query.severity) filter.severity = query.severity

  const limit = query.limit ?? 50
  const offset = query.offset ?? 0

  const [insights, total] = await Promise.all([
    fastify.models.Insight
      .find(filter as never)
      .sort({ status: 1, detectedAt: -1 })
      .skip(offset)
      .limit(limit),
    fastify.models.Insight.countDocuments(filter as never)
  ])

  const language = query.language ?? 'mn'

  return { items: insights.map((insight) => toResponse(insight, language)), total, limit, offset }
}

function toResponse (insight: Insight, language: Language) {
  return {
    id: insight._id.toHexString(),
    type: insight.type,
    severity: insight.severity,
    title: inLanguage(insight.title, language),
    body: inLanguage(insight.body, language),
    suggestedAction: insight.suggestedAction === undefined
      ? null
      : inLanguage(insight.suggestedAction, language),
    evidence: insight.evidence.map((entry) => ({
      metricKey: entry.metricKey,
      from: entry.from ?? null,
      to: entry.to,
      change: entry.change ?? null,
      threshold: entry.threshold ?? null
    })),
    status: insight.status,
    detectedAt: insight.detectedAt.toISOString(),
    lastSeenAt: insight.lastSeenAt.toISOString(),
    resolvedAt: insight.resolvedAt?.toISOString() ?? null,
    occurrences: insight.occurrences
  }
}
