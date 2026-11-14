import { MeasureInput, Measurement } from '../../types'
import { Models } from '../models'
import { actionMeasurements } from './actions'
import { progressMeasurements } from './progress'
import { scheduleMeasurements } from './schedule'
import { ConnectionScope, CoreTasks } from './scope'
import { taskMeasurements } from './tasks'

/**
 * The day's figures for one AllCall connection.
 *
 * Each group of numbers is counted in one aggregation — the tasks, their
 * progress by phase, the actions — rather than a query per metric.
 */
export async function measure (models: Models, tasks: CoreTasks, input: MeasureInput): Promise<Measurement[]> {
  const { at, period, nextWeek, project } = input
  const scope: ConnectionScope = {
    orgId: input.orgId,
    projectId: input.projectId,
    integrationId: input.integrationId
  }

  // Worked out once and handed on, because the schedule compares progress
  // against the calendar: a second computation is free to disagree with this
  // one.
  const progress = await progressMeasurements(models, tasks, scope)

  return [
    ...await taskMeasurements(tasks, scope, period.start, nextWeek),
    ...progress,
    ...await actionMeasurements(models, scope, at),
    ...await scheduleMeasurements(models, scope, at, project, progress[0]?.value ?? 0)
  ]
}
