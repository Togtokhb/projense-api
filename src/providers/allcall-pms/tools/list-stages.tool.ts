import { ProviderTool } from '../../types'
import { Models } from '../models'
import { CoreTasks, activeTasks } from '../metrics/scope'
import { stageProgress } from '../metrics/progress'
import { dayBounds } from '../../../shared/time'

/**
 * The plan's phases with how far each has got. Phases overlap, so "the
 * current stage" can be more than one; `active` says which.
 */
export function listStagesTool (models: Models, tasks: CoreTasks): ProviderTool {
  return {
    name: 'list_stages',
    title: 'Stages of the plan',
    description:
      'Every phase of the plan in order: its share of the whole project, its dates, how far its work ' +
      'has got (0-100, the figure behind progress_ratio) and its tasks by status. A phase is active ' +
      'when today falls within its dates or it has work in progress; more than one can be.',
    inputShape: {},
    promptHint: 'list_stages to say which phase the project is in and how far each has got.',

    async run ({ scope, timeZone }) {
      const connection = { orgId: scope.orgId, projectId: scope.projectId, integrationId: scope.integrationId }
      const today = dayBounds(new Date(), timeZone)

      const [stages, progress, counts] = await Promise.all([
        models.Stage.find({ ...connection, missingSince: { $exists: false } }).sort({ order: 1 }),
        stageProgress(tasks, connection),
        tasks.aggregate([
          { $match: activeTasks(connection) },
          {
            $group: {
              _id: '$source.containerExternalId',
              total: { $sum: 1 },
              done: { $sum: { $cond: [{ $eq: ['$status', 'done'] }, 1, 0] } },
              inProgress: { $sum: { $cond: [{ $eq: ['$status', 'in_progress'] }, 1, 0] } },
              todo: { $sum: { $cond: [{ $eq: ['$status', 'todo'] }, 1, 0] } },
              // The same rule as the tasks_overdue metric.
              overdue: {
                $sum: {
                  $cond: [{
                    $and: [
                      { $ne: ['$status', 'done'] },
                      { $ne: ['$dueDate', null] },
                      { $lt: ['$dueDate', today.start] }
                    ]
                  }, 1, 0]
                }
              }
            }
          }
        ])
      ])

      // Joined on the phase's id rather than its name: two phases may be
      // called the same thing, and a renamed one is still the same phase.
      const progressOf = new Map(progress.map((row) => [row.stage, row.progress]))
      const countsOf = new Map(counts.map((row) => [row._id as string | null, row]))

      return stages.map((stage) => {
        const stageId = stage.source.externalId
        const tasks = countsOf.get(stageId)
        const startDate = stage.startDate?.toISOString().slice(0, 10) ?? null
        const finishDate = stage.finishDate?.toISOString().slice(0, 10) ?? null
        // Dates are whole days: a phase finishing on the 30th runs through it.
        const scheduledNow = startDate !== null && finishDate !== null &&
          startDate <= today.key && today.key <= finishDate
        const inProgress = tasks?.inProgress ?? 0

        return {
          name: stage.name,
          order: stage.order,
          weightPercent: stage.weightPercent,
          startDate,
          finishDate,
          progress: Math.round(progressOf.get(stageId) ?? 0),
          tasks: {
            total: tasks?.total ?? 0,
            done: tasks?.done ?? 0,
            inProgress,
            todo: tasks?.todo ?? 0,
            overdue: tasks?.overdue ?? 0
          },
          active: scheduledNow || inProgress > 0
        }
      })
    }
  }
}
