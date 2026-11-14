import { metricUnit } from '../../modules/metrics/metric-catalog'
import { metricsInWindow } from '../../modules/metrics/metric-window'
import { isStale } from '../../modules/integrations/freshness'
import { inLanguage } from '../../shared/language'
import { McpToolDefinition } from './tool.types'
import { localDateKey } from '../../shared/time'

/**
 * The single call that answers "what is this project and how is it doing",
 * including how old the answer is.
 */
const tool: McpToolDefinition = {
  name: 'get_project_overview',
  title: 'Project overview',
  description:
    'Current state of the project: its `state` in the plan, whether it is archived, the ' +
    'health verdict with ' +
    'every signal behind it, the latest value of every metric with the unit it is read in, ' +
    'and when the data was last collected. Start here — it answers most questions on its own.',
  inputShape: {},

  async run ({ scope, models, timeZone }) {
    const [project, health, metrics] = await Promise.all([
      models.Project.findOne({ _id: scope.projectId, orgId: scope.orgId }),
      models.HealthEvaluation.findOne({ orgId: scope.orgId, projectId: scope.projectId })
        .sort({ periodStart: -1 }),
      // No window: the latest reading of each metric is the project's current
      // state, however long ago it was taken.
      metricsInWindow(models.MetricSnapshot, { orgId: scope.orgId, projectId: scope.projectId })
    ])

    if (!project) throw new Error('Project not found')

    const readings = [...metrics.values()]

    const measuredAt = readings.reduce<Date | null>(
      (latest, reading) => (latest === null || reading.computedAt > latest ? reading.computedAt : latest),
      null
    )

    // The day the figures describe, which `asOf` cannot say: it is an instant
    // in UTC, and local midnight kept as one names the day before for any zone
    // east of it. This tool takes no window, so the day is the only thing that
    // places the numbers in time.
    const measuredOn = readings.reduce<Date | null>(
      (latest, reading) => (latest === null || reading.periodStart > latest ? reading.periodStart : latest),
      null
    )

    return {
      name: project.name,
      description: project.description ?? null,
      // `state`, not `status`: the verdict below carries that word one level
      // down, and they answer different questions — whether anybody is working
      // on this, and whether it is going well. Stored as `status`.
      state: project.status,
      // An archived project's figures are its history, not its present.
      archived: project.archived,
      archivedAt: project.archivedAt?.toISOString() ?? null,
      startDate: project.startDate?.toISOString().slice(0, 10) ?? null,
      targetDate: project.targetDate?.toISOString().slice(0, 10) ?? null,
      health: {
        // From the evaluation the rest of this block comes from. Reading one
        // field from the project's copy instead is how a verdict ends up
        // disagreeing with its own reasons.
        status: health?.status ?? project.health,
        // Asked now rather than taken from the verdict: how old the data is
        // changes by the minute, while the verdict it qualifies does not.
        stale: isStale(scope.integrations),
        changedAt: project.healthChangedAt?.toISOString() ?? null,
        previousStatus: health?.previousStatus ?? null,
        changed: health?.changed ?? false,
        evaluatedAt: health?.evaluatedAt?.toISOString() ?? null,
        // The reasons, here rather than behind a second call: the verdict on
        // its own is a word somebody has to take on trust, and every agent
        // that asked for one asked for the other.
        signals: (health?.signals ?? []).map((signal) => ({
          signal: signal.signal,
          severity: signal.severity,
          metricKey: signal.metricKey,
          // Both numbers below are in it: a signal compares one metric with a
          // threshold set in that metric's own unit.
          unit: metricUnit(signal.metricKey),
          value: signal.value,
          threshold: signal.threshold,
          message: inLanguage(signal.message, 'en')
        }))
      },
      // Each with its unit, because 0.32, 9 and 176.337 are a share, a count
      // and a number of hours, and nothing else in the answer says which.
      metrics: Object.fromEntries([...metrics].map(([metricKey, reading]) => [
        metricKey,
        { value: reading.value, unit: metricUnit(metricKey) }
      ])),
      // Without this, a confident summary can be written about week-old data.
      asOf: measuredAt?.toISOString() ?? null,
      measuredOn: measuredOn ? localDateKey(measuredOn, timeZone) : null
    }
  }
}

export default tool
