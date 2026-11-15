import { Types } from 'mongoose'
import { TaskNote } from '../types'
import { Models } from './models'
import { ConnectionScope, visibleActions } from './metrics/scope'

const WAITING = { mn: 'Батлалт хүлээж байна', en: 'Awaiting approval' }

/**
 * Which of the tasks named have a report nobody has decided on, and since when.
 *
 * The same reading as the pending_actions metric, so the rows marked in a list
 * and the figure beside it are one count.
 */
export async function taskNotes (
  models: Models,
  scope: ConnectionScope,
  taskIds: Types.ObjectId[]
): Promise<Map<string, TaskNote>> {
  if (taskIds.length === 0) return new Map()

  const waiting: { _id: Types.ObjectId; since: Date | null }[] = await models.Action.aggregate([
    { $match: { ...visibleActions(scope), reviewState: 'pending', taskId: { $in: taskIds } } },
    { $group: { _id: '$taskId', since: { $min: '$source.createdAt' } } }
  ])

  return new Map(waiting.map((row) => [
    row._id.toHexString(),
    { label: WAITING, ...(row.since ? { since: new Date(row.since) } : {}) }
  ]))
}
