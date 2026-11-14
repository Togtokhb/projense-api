import { FastifyInstance } from 'fastify'
import { Language, everyLanguage, inLanguage } from '../../shared/language'
import { Types } from 'mongoose'
import { dayBounds } from '../../shared/time'
import { HealthSignal } from './health.model'
import {
  defaultHealthRules,
  HealthRule,
  severityOf,
  signalSentence,
  worstOf
} from './health-rules'
import { HealthStatus } from '../../shared/health'
import { isStale } from '../integrations/freshness'
import { METRIC_KEYS } from '../metrics/metric-catalog'

export interface EvaluateOptions {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  at?: Date;
  syncRunId?: Types.ObjectId;
}

export interface EvaluationResult {
  status: HealthStatus;
  /** Where the local day began, not what the project held a moment ago. */
  previousStatus?: HealthStatus;
  /** Whether the day has moved from `previousStatus`; true stays true. */
  changed: boolean;
  signals: HealthSignal[];
}

/**
 * Turns the day's metrics into a verdict, and records why.
 *
 * The engine reads measurements rather than raw records: every threshold names
 * a metric, so a reader can follow a verdict back to the number that caused it
 * and the number back to the records it counted.
 */
export async function evaluateHealth (
  fastify: FastifyInstance,
  options: EvaluateOptions
): Promise<EvaluationResult> {
  const at = options.at ?? new Date()
  const period = dayBounds(at, fastify.config.TIMEZONE)
  const scope = { orgId: options.orgId, projectId: options.projectId }

  const project = await fastify.models.Project.findOne({ _id: scope.projectId, orgId: scope.orgId })
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const providers = await connectedProviders(fastify, scope.orgId, scope.projectId)
  const rules = effectiveRules(project.healthRules, providers)
    .filter((rule) => rule.enabled !== false)

  const values = await latestValues(fastify, scope, period.start)

  if (values.size === 0) {
    const previous = await fastify.models.HealthEvaluation
      .findOne(scope)
      .sort({ periodStart: -1 })

    // Nothing measured for this day. If the project has never been measured at
    // all, that is a verdict of its own: calling it healthy would be the most
    // misleading answer available.
    if (!previous) {
      return persist(fastify, scope, period.start, at, options.syncRunId, project.health, {
        status: 'unknown',
        signals: [],
        rules
      })
    }

    // Otherwise nothing is written. The last verdict stands with the date it
    // was reached, which is what a reader needs in order to distrust it. The
    // alternatives are worse: `unknown` would send "health changed" twice over
    // one missed day, and restating yesterday's verdict under today's date
    // would claim a measurement that was never taken.
    fastify.log.warn(
      { projectId: scope.projectId.toHexString(), periodStart: period.start },
      'no measurements for this day, so the last verdict is left standing'
    )

    return {
      status: previous.status,
      previousStatus: previous.previousStatus,
      changed: false,
      signals: previous.signals
    }
  }

  const signals: HealthSignal[] = []

  for (const rule of rules) {
    const value = values.get(rule.metricKey)
    if (value === undefined) continue

    const severity = severityOf(rule, value)
    if (!severity) continue

    signals.push({
      signal: rule.signal,
      severity,
      metricKey: rule.metricKey,
      value,
      threshold: severity === 'critical' ? rule.critical : rule.atRisk,
      // Written in both languages here, where the two percentages the
      // schedule sentence is worded from are already in hand. Re-rendering it
      // later would mean either storing them a second time — they are already
      // in `metric_snapshots` under this same day — or wording the sentence
      // from the variance metric, which reads a point out.
      message: everyLanguage((language) => signalSentence(language, rule.signal, value, {
        progress: values.get('progress_ratio'),
        expected: values.get('expected_progress_ratio')
      }))
    })
  }

  return persist(fastify, scope, period.start, at, options.syncRunId, project.health, {
    status: worstOf(signals.map((signal) => signal.severity)),
    signals,
    rules
  })
}

/**
 * Every metric measured on the day being judged, and only that day.
 *
 * Bounded because a verdict for a day has to rest on that day's measurements.
 * Reading the newest value of all time meant two things, both wrong: a day
 * whose collection failed was judged on last week's numbers, and re-running an
 * old day wrote today's figures into it, quietly rewriting the history a
 * verdict is supposed to explain.
 */
async function latestValues (
  fastify: FastifyInstance,
  scope: object,
  periodStart: Date
): Promise<Map<string, number>> {
  const snapshots = await fastify.models.MetricSnapshot.find({ ...scope, periodStart } as never)

  return new Map(snapshots.map((snapshot) => [snapshot.metricKey as string, snapshot.value]))
}

/**
 * Writes the day's verdict.
 *
 * One row per project per local day, rewritten in place: a formula can be
 * fixed and the day re-run without leaving a second answer behind.
 *
 * `previousStatus` and `changed` describe the evaluation that wrote them, not
 * the day the row is keyed by, and the alerts read them a moment later to
 * decide whether a transition is worth reporting and how to word it.
 *
 * So re-running a day overwrites them with "nothing moved" — true of the
 * re-run, and not the whole story of the day. Nothing is lost by that: a
 * verdict only moves when it is evaluated, and every evaluation writes a row,
 * so the run of daily `status` values is itself the record of when the project
 * changed. A stored copy of it would be a second answer to a question the
 * rows already answer.
 */
async function persist (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  periodStart: Date,
  at: Date,
  syncRunId: Types.ObjectId | undefined,
  currentStatus: HealthStatus,
  outcome: { status: HealthStatus; signals: HealthSignal[]; rules: HealthRule[] }
): Promise<EvaluationResult> {
  const changed = outcome.status !== currentStatus

  await fastify.models.HealthEvaluation.updateOne(
    { ...scope, granularity: 'day', periodStart },
    {
      $set: {
        status: outcome.status,
        previousStatus: currentStatus,
        changed,
        signals: outcome.signals,
        // The thresholds of the moment, so an old verdict stays explainable
        // after they are changed.
        rulesUsed: outcome.rules,
        evaluatedAt: at,
        syncRunId
      }
    },
    { upsert: true }
  )

  const projectChanges: Record<string, unknown> = {
    health: outcome.status,
    healthEvaluatedAt: at
  }
  // Only a real transition moves this: alert rules fire on changes, and a
  // timestamp that moved on every sync would fire them every sync.
  if (changed) projectChanges.healthChangedAt = at

  await fastify.models.Project.updateOne({ _id: scope.projectId, orgId: scope.orgId }, projectChanges)

  return {
    status: outcome.status,
    previousStatus: currentStatus,
    changed,
    signals: outcome.signals
  }
}

/** The current verdict with its reasons, read from the stored evaluation. */
export async function projectHealth (
  fastify: FastifyInstance,
  orgId: string,
  projectId: string,
  language: Language
) {
  if (!Types.ObjectId.isValid(projectId)) throw fastify.httpErrors.notFound('Project not found')

  const project = await fastify.models.Project.findOne({ _id: projectId, orgId })
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const [latest, integrations] = await Promise.all([
    fastify.models.HealthEvaluation.findOne({ orgId, projectId }).sort({ periodStart: -1 }),
    fastify.models.Integration
      .find({ orgId: project.orgId, projectId: project._id })
      .select('provider lastSuccessfulSyncAt')
  ])

  return {
    status: project.health,
    evaluatedAt: project.healthEvaluatedAt?.toISOString() ?? null,
    changedAt: project.healthChangedAt?.toISOString() ?? null,
    // Asked now, not read from the verdict: how old the data is changes by the
    // minute, while the verdict it qualifies does not.
    stale: isStale(integrations),
    signals: (latest?.signals ?? []).map((signal: HealthSignal) => ({
      signal: signal.signal,
      severity: signal.severity,
      metricKey: signal.metricKey,
      value: signal.value,
      threshold: signal.threshold,
      message: inLanguage(signal.message, language)
    })),
    rules: statedRules(project.healthRules, integrations.map((integration) => integration.provider))
  }
}

/**
 * The rules a project is judged by: its own, or the defaults for the providers
 * it is connected to when it has none.
 *
 * A stored rule on a metric that has since left the catalogue is dropped
 * first. It has nothing left to measure, and the response would refuse to
 * serialise its key. A project left with no rules at all is treated as one
 * that never set any — judging it by nothing would call it healthy whatever
 * its numbers said.
 *
 * Shared by the evaluation and the answer that states its rules, so the two
 * can never describe different sets.
 */
function effectiveRules (stored: HealthRule[] | undefined, providers: string[]): HealthRule[] {
  const known = (stored ?? []).filter((rule) => METRIC_KEYS.includes(rule.metricKey))

  return known.length > 0 ? known : defaultHealthRules(providers)
}

/**
 * Which providers the project is connected to, closed ones included: a
 * provider's rules belong to the project for as long as its connection does,
 * whether or not it is syncing today.
 */
async function connectedProviders (
  fastify: FastifyInstance,
  orgId: Types.ObjectId,
  projectId: Types.ObjectId
): Promise<string[]> {
  return fastify.models.Integration.distinct('provider', { orgId, projectId })
}

/**
 * The rules a project is judged by, with `enabled` always stated.
 *
 * A rule is stored without the field when nobody has switched it off, and
 * `evaluate` reads that as on (`enabled !== false`). Sending it out that way
 * asks every reader to know the same convention, and the interface got it
 * wrong once already: an absent field is easy to read as `false`, which would
 * mark every rule that produced the verdict as disabled.
 *
 * So the answer says what it means. `enabled` is a boolean on the way out,
 * never missing.
 */
function statedRules (stored: HealthRule[] | undefined, providers: string[]): HealthRule[] {
  // Field by field rather than spread. Stored rules are Mongoose subdocuments
  // now that the field has a schema, and spreading one copies its internals
  // instead of its values — the reply came out empty and the serialiser, not
  // the database, was what said so.
  return effectiveRules(stored, providers).map((rule) => ({
    signal: rule.signal,
    metricKey: rule.metricKey,
    op: rule.op,
    atRisk: rule.atRisk,
    critical: rule.critical,
    enabled: rule.enabled !== false
  }))
}

/** Replaces the project's thresholds. An empty list restores the defaults. */
export async function updateHealthRules (
  fastify: FastifyInstance,
  orgId: string,
  projectId: string,
  rules: HealthRule[]
) {
  if (!Types.ObjectId.isValid(projectId)) throw fastify.httpErrors.notFound('Project not found')

  const duplicates = rules.filter((rule, index) =>
    rules.findIndex((other) => other.signal === rule.signal) !== index)
  if (duplicates.length > 0) {
    throw fastify.httpErrors.badRequest(`Duplicate signals: ${duplicates.map((rule) => rule.signal).join(', ')}`)
  }

  for (const rule of rules) {
    // A critical threshold that is easier to cross than the at-risk one would
    // make every at-risk signal critical instead.
    const ordered = rule.op === '>' ? rule.critical >= rule.atRisk : rule.critical <= rule.atRisk
    if (!ordered) {
      throw fastify.httpErrors.badRequest(
        `Rule ${rule.signal}: the critical threshold must be beyond the at-risk one`
      )
    }
  }

  const project = await fastify.models.Project.findOneAndUpdate(
    { _id: projectId, orgId },
    rules.length > 0 ? { healthRules: rules } : { $unset: { healthRules: '' } },
    { returnDocument: 'after' }
  )
  if (!project) throw fastify.httpErrors.notFound('Project not found')

  const providers = await connectedProviders(fastify, project.orgId, project._id)
  return { rules: statedRules(project.healthRules, providers) }
}
