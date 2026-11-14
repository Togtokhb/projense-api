import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { DayBounds, dayBounds, weekBounds } from '../../shared/time'
import { Measurement } from '../../providers/types'
import { providerDefinition } from '../../providers/registry'
import { Integration } from '../integrations/integration.model'
import { MetricKey, TASKS_REQUIRED_METRICS, metricDefinition } from './metric-catalog'

export interface CollectOptions {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  /** The instant to measure at; the local day it falls in becomes the period. */
  at?: Date;
  syncRunId?: Types.ObjectId;
}

export type { Measurement }

/**
 * Computes the day's metrics for one project and stores them.
 *
 * The figures are worked out by `computeMetrics` and only then written, so
 * what is stored is exactly what was computed. Recomputing the same day
 * overwrites the same rows, so a fix to a formula can simply be re-run.
 */
export async function collectMetrics (
  fastify: FastifyInstance,
  options: CollectOptions
): Promise<{ metricsWritten: number }> {
  // Resolved once and handed to both halves, so the figures and the row they
  // are stored under describe the same instant.
  const at = options.at ?? new Date()
  const period = dayBounds(at, fastify.config.TIMEZONE)
  const scope = { orgId: options.orgId, projectId: options.projectId }

  const measurements = await computeMetrics(fastify, { ...options, at })

  if (measurements.length === 0) return { metricsWritten: 0 }

  await writeSnapshots(fastify, scope, period, at, options.syncRunId, measurements)
  await recordProjectProgress(fastify, scope, measurements)

  return { metricsWritten: measurements.length }
}

/**
 * Computes the day's metrics for one project without storing anything.
 *
 * What the records say is the providers' to work out: each connection measures
 * what it collected. The core adds only what it can answer from its own data —
 * how long until the target date, and how long since the data was refreshed.
 *
 * A closed connection is not measured. Its records are whatever it last
 * collected, and figures recomputed from them would be presented as today's;
 * it still counts towards how long ago the data was refreshed, which is the
 * one thing that is true of it today.
 */
export async function computeMetrics (
  fastify: FastifyInstance,
  options: CollectOptions
): Promise<Measurement[]> {
  const at = options.at ?? new Date()
  const period = dayBounds(at, fastify.config.TIMEZONE)
  // Stepped from local noon of the day a week on, so a zone that moves its
  // clocks cannot land the step on the wrong date.
  const nextWeek = weekBounds(new Date(period.start.getTime() + 7.5 * 86_400_000), fastify.config.TIMEZONE)
  const scope = { orgId: options.orgId, projectId: options.projectId }

  const [project, integrations] = await Promise.all([
    fastify.models.Project.findOne({ _id: scope.projectId, orgId: scope.orgId }),
    fastify.models.Integration
      .find(scope)
      .select('provider role status')
  ])

  const measured: Measurement[] = []

  for (const integration of integrations) {
    if (integration.status === 'disabled') continue

    const measurements = await fastify.providers[integration.provider].measure({
      ...scope,
      integrationId: integration._id,
      at,
      period,
      nextWeek,
      project: { startDate: project?.startDate, targetDate: project?.targetDate }
    })

    measured.push(...withinContract(fastify, integration, measurements))
  }

  return measured
}

/**
 * Keeps a provider to what it declared.
 *
 * A metric outside its role's requirements and its own extras is dropped: it
 * is either a figure for a concept the provider does not have — the zero that
 * would claim a project with no approval step has nothing waiting — or a
 * mistake, and stored, either would be read as a measurement. A required one
 * missing is only logged; the rest of the day's figures still stand.
 */
function withinContract (
  fastify: FastifyInstance,
  integration: Pick<Integration, '_id' | 'provider' | 'role'>,
  measurements: Measurement[]
): Measurement[] {
  const definition = providerDefinition(integration.provider)
  const required: readonly MetricKey[] = integration.role === 'tasks' ? TASKS_REQUIRED_METRICS : []
  const allowed = new Set<string>([...required, ...Object.keys(definition.catalog.metrics)])

  const kept = measurements.filter((measurement) => allowed.has(measurement.key))
  const dropped = measurements.filter((measurement) => !allowed.has(measurement.key))
  const missing = required.filter((key) => !kept.some((measurement) => measurement.key === key))

  if (dropped.length > 0) {
    fastify.log.error(
      {
        integrationId: integration._id,
        provider: integration.provider,
        metrics: dropped.map((measurement) => measurement.key)
      },
      'provider measured metrics it does not declare'
    )
  }
  if (missing.length > 0) {
    fastify.log.warn(
      { integrationId: integration._id, provider: integration.provider, metrics: missing },
      'provider left out metrics its role requires'
    )
  }

  return kept
}

/** Stores the measurements as the day's snapshots, one row per metric. */
async function writeSnapshots (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  period: DayBounds,
  at: Date,
  syncRunId: Types.ObjectId | undefined,
  measurements: Measurement[]
): Promise<void> {
  await fastify.models.MetricSnapshot.bulkWrite(
    measurements.map((measurement) => {
      const definition = metricDefinition(measurement.key)

      return {
        updateOne: {
          filter: {
            ...scope,
            metricKey: measurement.key,
            granularity: 'day',
            periodStart: period.start,
            dimensionKey: ''
          },
          update: {
            $set: {
              kind: definition.kind,
              unit: definition.unit,
              value: measurement.value,
              sampleSize: measurement.sampleSize,
              periodEnd: period.end,
              computedAt: at,
              syncRunId
            }
          },
          upsert: true
        }
      }
    }) as never[],
    { ordered: false }
  )
}

/**
 * Keeps the project's own percentage in step with what was just measured.
 *
 * The figure is on the project as well as in the snapshots because the
 * portfolio list needs one number per row and cannot look up a measurement for
 * each — the same reason `health` is kept there. It is written here, in the
 * pass that computed it, so the copy is never older than the numbers behind it.
 *
 * One figure, the same one the weekly report states, so a reader who opens the
 * portfolio and the report finds one number rather than two.
 */
async function recordProjectProgress (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  measurements: Measurement[]
): Promise<void> {
  const valueOf = (key: MetricKey) =>
    measurements.find((measurement) => measurement.key === key)?.value

  const ratio = valueOf('progress_ratio')
  // Nothing progress-like was measured — no task system is connected, or the
  // one there is has been closed — so the last figure stands rather than being
  // replaced by a zero nobody computed.
  if (ratio === undefined) return

  const expected = valueOf('expected_progress_ratio')

  await fastify.models.Project.updateOne(
    { _id: scope.projectId, orgId: scope.orgId },
    {
      $set: {
        progress: asPercent(ratio),
        ...(expected === undefined ? {} : { expectedProgress: asPercent(expected) })
      },
      // Removed rather than left behind when nothing dates the work: the row
      // then shows no expectation, instead of an expectation of nothing.
      ...(expected === undefined ? { $unset: { expectedProgress: '' } } : {})
    }
  )
}

/**
 * A ratio as the whole percent a column can show.
 *
 * Clamped because the model's own bounds are not enforced on an update: a
 * phase reporting more than a hundred per cent would otherwise be stored as it
 * arrived. The snapshots keep the precision.
 */
function asPercent (ratio: number): number {
  return Math.min(100, Math.max(0, Math.round(ratio * 100)))
}
