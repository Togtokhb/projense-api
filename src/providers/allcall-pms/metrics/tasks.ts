import { Measurement } from '../../types'
import { round } from '../../../shared/math'
import { ConnectionScope, CoreTasks, activeTasks } from './scope'

/** Counts over the current state of the tasks. */
export async function taskMeasurements (
  tasks: CoreTasks,
  scope: ConnectionScope,
  today: Date,
  nextWeek: { start: Date; end: Date }
): Promise<Measurement[]> {
  const active = activeTasks(scope)
  // A field that was never set is not null to an aggregation, and sorts below
  // every date: read through this, an absent date is one value to test for.
  const dueDate = { $ifNull: ['$dueDate', null] }
  const startDate = { $ifNull: ['$startDate', null] }

  const [result] = await tasks.aggregate([
    { $match: active },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        done: { $sum: { $cond: [{ $eq: ['$status', 'done'] }, 1, 0] } },
        overdue: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $ne: ['$status', 'done'] },
                  { $ne: [dueDate, null] },
                  { $lt: [dueDate, today] }
                ]
              },
              1,
              0
            ]
          }
        },
        dueSoon: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $ne: ['$status', 'done'] },
                  { $gte: ['$dueDate', nextWeek.start] },
                  { $lt: ['$dueDate', nextWeek.end] }
                ]
              },
              1,
              0
            ]
          }
        },
        // Late to start but not yet late to finish: once the due date passes
        // the task is overdue, and is counted there instead of twice.
        startOverdue: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $eq: ['$status', 'todo'] },
                  { $ne: [startDate, null] },
                  { $lt: [startDate, today] },
                  { $or: [{ $eq: [dueDate, null] }, { $gte: [dueDate, today] }] }
                ]
              },
              1,
              0
            ]
          }
        },
        undated: {
          $sum: {
            $cond: [{ $and: [{ $ne: ['$status', 'done'] }, { $eq: [dueDate, null] }] }, 1, 0]
          }
        }
      }
    }
  ])

  const total = result?.total ?? 0
  const done = result?.done ?? 0
  const overdue = result?.overdue ?? 0

  return [
    { key: 'tasks_total', value: total },
    { key: 'tasks_done', value: done },
    { key: 'tasks_overdue', value: overdue },
    { key: 'tasks_due_soon', value: result?.dueSoon ?? 0 },
    { key: 'tasks_start_overdue', value: result?.startOverdue ?? 0 },
    { key: 'tasks_undated', value: result?.undated ?? 0 },
    // A ratio of nothing is zero rather than absent, so a chart does not break
    // on a project that has not been synced yet.
    { key: 'overdue_ratio', value: total > 0 ? round(overdue / total) : 0 }
  ]
}
