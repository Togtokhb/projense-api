import { Measurement } from '../../types'
import { round } from '../../../shared/math'
import { Models } from '../models'
import { ConnectionScope, visibleActions } from './scope'

/**
 * What is waiting on a decision right now, counted as work rather than as
 * submissions: a report sent twice is one piece of work waiting, not two.
 */
export async function actionMeasurements (
  models: Models,
  scope: ConnectionScope,
  at: Date
): Promise<Measurement[]> {
  const [pending] = await models.Action.aggregate([
    { $match: { ...visibleActions(scope), reviewState: 'pending' } },
    { $group: { _id: null, tasks: { $addToSet: '$taskId' }, oldest: { $min: '$source.createdAt' } } }
  ])

  return [
    { key: 'pending_actions', value: pending?.tasks?.length ?? 0 },
    {
      key: 'oldest_pending_hours',
      value: pending?.oldest ? round((at.getTime() - new Date(pending.oldest).getTime()) / 3_600_000) : 0
    }
  ]
}
