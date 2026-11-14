import { Types } from 'mongoose'
import { MappedTask } from '../records'
import { markMissing } from './mark-missing'
import { SyncTarget } from './target'
import { hashOf, splitFields } from './fields'

/**
 * Writes what the core reads: the same work, in the words every provider
 * shares.
 *
 * Two passes rather than one, because a parent may be stored after its child:
 * the link between them can only be made once every task is in. Returns what
 * the pass did, and each task's id, which the updates on it are hung from.
 *
 * When a task was finished is a third pass, `datestampFinished`, run by the
 * caller once those updates are stored.
 */
export async function storeCoreTasks (
  target: SyncTarget,
  syncRunId: Types.ObjectId,
  now: Date,
  items: MappedTask[]
): Promise<{ counts: CoreCounts; ownerIds: Map<string, Types.ObjectId> }> {
  const written = await upsert(target, syncRunId, now, items)
  await linkParents(target)
  return written
}

export interface CoreCounts {
  tasksStored: number;
  tasksCreated: number;
  tasksChanged: number;
  tasksMissing: number;
}

/**
 * The fields the core keeps of a task, as they are hashed and written.
 *
 * `completedAt` and `parentId` are not among them: both are filled by a later
 * pass, and hashing a field this pass cannot know would mark every task as
 * changed on the sync that finally works it out.
 */
export function coreFields (projectId: Types.ObjectId, item: MappedTask): Record<string, unknown> {
  return {
    projectId,
    'source.externalKey': item.source.externalKey,
    'source.parentExternalId': item.parentExternalId,
    'source.containerExternalId': item.stageExternalId,
    'source.groupLabel': item.groupLabel,
    type: item.type,
    title: item.title,
    description: item.description,
    status: item.status,
    isContainer: item.isContainer,
    startDate: item.startDate,
    dueDate: item.dueDate,
    progress: item.progress
  }
}

async function upsert (
  target: SyncTarget,
  syncRunId: Types.ObjectId,
  now: Date,
  items: MappedTask[]
): Promise<{ counts: CoreCounts; ownerIds: Map<string, Types.ObjectId> }> {
  const scope = { orgId: target.orgId, integrationId: target.integrationId }
  const incomingIds = items.map((item) => item.source.externalId)

  const existing = await target.tasks
    .find({ ...scope, 'source.externalId': { $in: incomingIds } }, { 'source.externalId': 1, contentHash: 1 })
    .lean()

  const known = new Map(existing.map((doc) => [doc.source.externalId, doc.contentHash]))
  const operations = []

  let created = 0
  let changed = 0

  for (const item of items) {
    const fields = coreFields(target.projectId, item)
    const contentHash = hashOf(fields)
    const previous = known.get(item.source.externalId)
    const isNew = previous === undefined
    const isChanged = !isNew && previous !== contentHash

    if (isNew) created++
    if (isChanged) changed++

    const changes: Record<string, unknown> = {
      lastSeenAt: now,
      lastSyncRunId: syncRunId,
      missingSince: undefined
    }
    if (isNew || isChanged) Object.assign(changes, fields, { contentHash, lastChangedAt: now })

    const { set, unset } = splitFields(changes)

    operations.push({
      updateOne: {
        filter: { ...scope, 'source.externalId': item.source.externalId },
        update: {
          $set: set,
          ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
          $setOnInsert: { firstSeenAt: now }
        },
        upsert: true
      }
    })
  }

  if (operations.length > 0) await target.tasks.bulkWrite(operations as never[], { ordered: false })

  const missing = await markMissing(target.tasks, scope, incomingIds, now)

  // Read after the write, because a record created a moment ago has no id
  // until then. Bounded by what arrived, like everything else here.
  const stored = await target.tasks
    .find({ ...scope, 'source.externalId': { $in: incomingIds } }, { 'source.externalId': 1 })
    .lean()

  return {
    counts: {
      tasksStored: items.length,
      tasksCreated: created,
      tasksChanged: changed,
      tasksMissing: missing
    },
    ownerIds: new Map(stored.map((doc) => [doc.source.externalId, doc._id]))
  }
}

/** Turns each task's `parentExternalId` into the id of the task it names. */
export async function linkParents (target: SyncTarget): Promise<void> {
  const scope = { orgId: target.orgId, integrationId: target.integrationId }

  const stored = await target.tasks
    .find(scope, { 'source.externalId': 1, 'source.parentExternalId': 1, parentId: 1 })
    .lean()

  const idOf = new Map(stored.map((doc) => [doc.source.externalId, doc._id]))
  const operations = []

  for (const doc of stored) {
    // A parent the source did not send is left unlinked rather than guessed
    // at; the external id stays, so the link is made as soon as it arrives.
    const parentId = doc.source.parentExternalId
      ? idOf.get(doc.source.parentExternalId)
      : undefined

    const current = doc.parentId?.toHexString()
    if (current === parentId?.toHexString()) continue

    operations.push({
      updateOne: {
        filter: { _id: doc._id },
        update: parentId ? { $set: { parentId } } : { $unset: { parentId: '' } }
      }
    })
  }

  if (operations.length > 0) await target.tasks.bulkWrite(operations as never[], { ordered: false })
}

/**
 * When each task was finished, as AllCall understands finishing: the latest
 * accepted report of a hundred per cent.
 *
 * AllCall gives no completion date of its own — its `finish_date` is the plan,
 * not what happened — so it is worked out here, once per sync, rather than by
 * every reader that wants to know what a week closed.
 */
export async function datestampFinished (target: SyncTarget): Promise<void> {
  const scope = { orgId: target.orgId, integrationId: target.integrationId }

  const rows = await target.models.Action.aggregate([
    {
      $match: {
        ...scope,
        kind: 'allcall_action',
        missingSince: { $exists: false },
        type: 'progress_reported',
        reviewState: 'accepted',
        reportedProgress: { $gte: 100 }
      }
    },
    { $group: { _id: '$taskId', completedAt: { $max: { $ifNull: ['$resolvedAt', '$source.createdAt'] } } } }
  ])

  const finished = new Map<string, Date>(
    rows.map((row) => [(row._id as Types.ObjectId).toHexString(), row.completedAt as Date])
  )

  const stored = await target.tasks.find(scope, { completedAt: 1 }).lean()
  const operations = []

  for (const doc of stored) {
    const completedAt = finished.get(doc._id.toHexString())
    if (completedAt?.getTime() === doc.completedAt?.getTime()) continue

    operations.push({
      updateOne: {
        filter: { _id: doc._id },
        // Reopened work loses its date rather than keeping the old one.
        update: completedAt ? { $set: { completedAt } } : { $unset: { completedAt: '' } }
      }
    })
  }

  if (operations.length > 0) await target.tasks.bulkWrite(operations as never[], { ordered: false })
}
