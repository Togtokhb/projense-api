import { Types } from 'mongoose'
import { FetchedStage } from '../records'
import { markMissing } from './mark-missing'
import { SyncTarget } from './target'

/**
 * Stores the weighted phases the source reported.
 *
 * No content hash and no change count. A phase has a name and a weight and
 * nothing that has to be told apart from a re-read, so there is nothing for a
 * hash to protect; and a weight that changed is a change to the contract,
 * which is not the sort of thing a sync should be reporting as activity.
 *
 * Two phases sharing a name are reported as a warning rather than merged in
 * silence: the weighted figure joins work to its phase by that name, so a
 * duplicate would fold two weights into one and quietly move the number that
 * answers how far along the project is.
 */
export async function storeStages (
  target: SyncTarget,
  syncRunId: Types.ObjectId,
  stages: FetchedStage[],
  now: Date = new Date()
): Promise<{
  stages: number;
  stagesMissing: number;
  duplicateStageNames: string[];
  /** Phases that arrived without the schedule they had last time. */
  undatedStageNames: string[];
}> {
  const scope = { orgId: target.orgId, integrationId: target.integrationId }
  const model = target.models.Stage

  const duplicateStageNames = [...new Set(
    stages
      .map((stage) => stage.name)
      .filter((name, index, all) => all.indexOf(name) !== index)
  )]

  // Read before the write, so a schedule the source has stopped sending can be
  // told from one it never had.
  const dated = new Set(
    (await model.find({ ...scope, missingSince: { $exists: false } }, { 'source.externalId': 1, finishDate: 1 }))
      .filter((stage) => stage.finishDate)
      .map((stage) => stage.source.externalId)
  )
  const undatedStageNames = stages
    .filter((stage) => !stage.finishDate && dated.has(stage.externalId))
    .map((stage) => stage.name)

  if (stages.length > 0) {
    await model.bulkWrite(stages.map((stage) => ({
      updateOne: {
        filter: { ...scope, 'source.externalId': stage.externalId },
        update: {
          $set: {
            projectId: target.projectId,
            name: stage.name,
            weightPercent: stage.weightPercent,
            order: stage.order,
            // A phase that omits its dates keeps the ones it had, and says so
            // through `undatedStageNames`. The provider drops them for a sync
            // and sends them again on the next; clearing would swing the
            // schedule onto the project's own span in between, moving the
            // verdict twice over a gap that closes itself.
            ...(stage.startDate ? { startDate: stage.startDate } : {}),
            ...(stage.finishDate ? { finishDate: stage.finishDate } : {}),
            lastSeenAt: now,
            lastSyncRunId: syncRunId
          },
          $unset: { missingSince: '' },
          $setOnInsert: { firstSeenAt: now }
        },
        upsert: true
      }
    })))
  }

  // Which ones did not arrive is left to the database rather than read back.
  const stagesMissing = await markMissing(
    model,
    scope,
    stages.map((stage) => stage.externalId),
    now
  )

  return { stages: stages.length, stagesMissing, duplicateStageNames, undatedStageNames }
}
