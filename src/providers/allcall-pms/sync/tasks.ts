import { Types } from 'mongoose'
import { MappedAction, MappedTask } from '../records'
import mapper from '../mapper'
import { SyncTarget } from './target'
import { hashOf, splitFields } from './fields'
import { datestampFinished, storeCoreTasks } from './core-tasks'

export interface StoreCounts {
  tasksStored: number;
  tasksCreated: number;
  tasksChanged: number;
  tasksMissing: number;
  /** Payloads the provider returned that could not be mapped at all. */
  tasksSkipped: number;
  actionsStored: number;
  actionsCreated: number;
  actionsChanged: number;
  actionsMissing: number;
  actionsSkipped: number;
  /** How many updates the source said were waiting, over the work it sent. */
  pendingReported: number;
}

/**
 * Writes the tasks and actions of one sync.
 *
 * Records are matched on their identity in the source system, so running the
 * same sync twice produces the same result. `lastSeenAt` moves on every sync,
 * but `lastChangedAt` moves only when the content actually differs — otherwise
 * "what changed since yesterday" would report everything, every time.
 *
 * Records the source no longer returns are marked rather than deleted: an
 * incomplete response would otherwise destroy history that cannot be refetched.
 */
export async function storeTasks (
  target: SyncTarget,
  syncRunId: Types.ObjectId,
  payloads: Record<string, unknown>[]
): Promise<StoreCounts> {
  const now = new Date()

  const items: MappedTask[] = []
  const actions: MappedAction[] = []
  let tasksSkipped = 0
  let actionsLostWithTask = 0

  for (const payload of payloads) {
    const item = mapper.mapTask(payload)
    const payloadActions = mapper.mapActions(payload)

    if (!item) {
      // Usually a status the mapping does not know yet. Counted and logged
      // rather than passed over, because silence here looks like a clean sync —
      // and the actions of an unstored item are lost with it.
      tasksSkipped++
      actionsLostWithTask += payloadActions.length
      target.log.warn(
        {
          integrationId: target.integrationId,
          actionsLost: payloadActions.length
        },
        'task payload could not be mapped'
      )
      continue
    }

    items.push(item)
    actions.push(...payloadActions)
  }

  // Before the updates, because an update names the task: its id has to exist
  // to be hung from.
  const { counts: itemCounts, ownerIds } =
    await storeCoreTasks(target, syncRunId, now, items)
  const actionCounts =
    await upsertActions(target, syncRunId, now, actions, ownerIds)

  // Last: when a task was finished is read from the updates just stored.
  await datestampFinished(target)

  return {
    ...itemCounts,
    tasksSkipped,
    ...actionCounts,
    actionsSkipped: actionCounts.actionsSkipped + actionsLostWithTask,
    // Counted from the items as they arrived rather than read back: a heading
    // repeats its children's figure, so only work is counted.
    pendingReported: items.reduce(
      (sum, item) => sum + (item.isContainer ? 0 : item.pendingCount ?? 0),
      0
    )
  }
}

/**
 * How many updates are stored as still waiting on somebody.
 *
 * Compared against what the source said was waiting, which the run counted as
 * the work arrived. A difference means the updates do not tell the whole story
 * — one was never returned, or one the source has since decided is still
 * marked as waiting here.
 */
export async function collectedPending (target: SyncTarget): Promise<number> {
  return target.models.Action.countDocuments({
    orgId: target.orgId,
    integrationId: target.integrationId,
    reviewState: 'pending',
    missingSince: { $exists: false }
  })
}

async function upsertActions (
  target: SyncTarget,
  syncRunId: Types.ObjectId,
  now: Date,
  actions: MappedAction[],
  ownerIds: Map<string, Types.ObjectId>
) {
  const scope = { orgId: target.orgId, integrationId: target.integrationId }

  // Identity is the action's id within its task: two tasks may each
  // have an action numbered 1.
  const keyOf = (taskId: Types.ObjectId, externalId: string) =>
    `${taskId.toHexString()}:${externalId}`

  // Only the actions of the tasks this sync carried. The rest have no
  // hash worth comparing, and reading them meant a sync loaded every action
  // the connection had ever produced — twenty per item over two years is where
  // this stopped fitting in memory.
  const owners = [...ownerIds.values()]

  const existing = await target.models.Action
    .find(
      { ...scope, taskId: { $in: owners } },
      { taskId: 1, 'source.externalId': 1, contentHash: 1 }
    )
    .lean()

  const known = new Map(existing.map((doc) => [keyOf(doc.taskId, doc.source.externalId), doc.contentHash]))
  const seen = new Set<string>()

  let created = 0
  let changed = 0
  let skipped = 0
  const operations = []

  for (const action of actions) {
    const taskId = ownerIds.get(action.taskExternalId)

    if (!taskId) {
      // Its task was skipped or never stored, so there is nothing to hang
      // this from. Counted so the loss is visible in the run.
      skipped++
      target.log.warn(
        { integrationId: target.integrationId, taskExternalId: action.taskExternalId },
        'action has no stored task'
      )
      continue
    }

    const externalId = action.source.externalId
    seen.add(keyOf(taskId, externalId))

    const fields: Record<string, unknown> = {
      projectId: target.projectId,
      'source.createdAt': action.source.createdAt,
      'source.updatedAt': action.source.updatedAt,
      type: action.type,
      author: action.author,
      comment: action.comment,
      reportedProgress: action.reportedProgress,
      reviewState: action.reviewState,
      sourceReviewState: action.sourceReviewState,
      resolvedAt: action.resolvedAt,
      reviewer: action.reviewer,
      reviewComment: action.reviewComment,
      attachments: action.attachments
    }

    const contentHash = hashOf(fields)
    const previous = known.get(keyOf(taskId, externalId))
    const isNew = previous === undefined
    const isChanged = !isNew && previous !== contentHash

    if (isNew) created++
    if (isChanged) changed++

    const changes: Record<string, unknown> = {
      lastSeenAt: now,
      lastSyncRunId: syncRunId,
      missingSince: undefined
    }

    if (isNew || isChanged) {
      Object.assign(changes, fields, { contentHash, lastChangedAt: now })
    }

    const { set, unset } = splitFields(changes)

    operations.push({
      updateOne: {
        filter: { ...scope, taskId, 'source.externalId': externalId },
        update: {
          $set: set,
          ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          $setOnInsert: { firstSeenAt: now }
        },
        upsert: true
      }
    })
  }

  if (operations.length > 0) {
    await target.models.Action.bulkWrite(operations as never[], { ordered: false })
  }

  // An action the provider stopped returning is marked like a task is:
  // left in place, but no longer counted as waiting on anyone.
  //
  // Worked out per task rather than over the whole connection, because an
  // action is identified by its id *within* its item: "not among the ids that
  // arrived" is only a true statement about one item at a time. Only the items
  // this sync carried are touched — an item the source stopped returning is
  // already marked missing itself, and its actions go with it.
  const arrived = new Map<string, string[]>()
  for (const taskId of owners) arrived.set(taskId.toHexString(), [])

  for (const key of seen) {
    const [owner, externalId] = key.split(':')
    arrived.get(owner)?.push(externalId)
  }

  const missing = (await target.models.Action.updateMany(
    {
      ...scope,
      missingSince: { $exists: false },
      $or: [
        // Whose task did not arrive at all. Nothing else marks these: the
        // metrics count an action by its own flag and never ask whether the
        // item it hangs from is still there, so an approval left unflagged
        // would go on waiting on somebody for good.
        { taskId: { $nin: owners } },
        // And, within the items that did arrive, whatever they stopped
        // carrying.
        ...[...arrived].map(([owner, externalIds]) => ({
          taskId: new Types.ObjectId(owner),
          'source.externalId': { $nin: externalIds }
        }))
      ]
    },
    { $set: { missingSince: now } }
  )).modifiedCount ?? 0

  return {
    actionsStored: actions.length,
    actionsCreated: created,
    actionsChanged: changed,
    actionsMissing: missing,
    actionsSkipped: skipped
  }
}
