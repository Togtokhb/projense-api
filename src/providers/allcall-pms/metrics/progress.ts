import { Measurement } from '../../types'
import { round } from '../../../shared/math'
import { Models } from '../models'
import { ConnectionScope, CoreTasks, activeTasks } from './scope'

/**
 * How far through the plan the project is.
 *
 * How far each piece of work has got, not how many pieces are finished:
 * counting only what is closed puts a task reported at ninety per cent with
 * the ones nobody has opened. "How many are closed" is a different question,
 * and `tasks_done` answers it.
 *
 * Each phase counts for the weight the source gives it. That weight cannot be
 * worked out from the work — that testing counts for four times as much as the
 * opening meeting is a term of the contract — but everything else is measured
 * here, from the progress stored against each piece of work. So the figure is
 * derived rather than borrowed, and can be followed back to the records that
 * produced it.
 *
 * A provider that weights nothing gets the plain average of the same figures,
 * which is the same question answered with what there is.
 */
export async function progressMeasurements (
  models: Models,
  tasks: CoreTasks,
  scope: ConnectionScope
): Promise<Measurement[]> {
  const rows = await stageProgress(tasks, scope)

  const stages = await models.Stage.find(
    { ...scope, missingSince: { $exists: false } },
    { 'source.externalId': 1, weightPercent: 1 }
  )
  const totalWeight = stages.reduce((sum, stage) => sum + stage.weightPercent, 0)

  // Weights that sum to nothing carry no information about which phase matters.
  if (stages.length === 0 || totalWeight <= 0) {
    const items = rows.reduce((sum, row) => sum + row.items, 0)
    // A ratio of nothing is zero rather than absent, so a chart does not break
    // on a project that has not been synced yet.
    if (items === 0) return [{ key: 'progress_ratio', value: 0, sampleSize: 0 }]

    const total = rows.reduce((sum, row) => sum + row.progress * row.items, 0)
    return [{ key: 'progress_ratio', value: round(total / items / 100), sampleSize: items }]
  }

  // Joined on the phase's id, not its name: two phases may be called the
  // same thing, and a renamed one is still the phase the work was done in.
  const measured = new Map(rows.map((row) => [row.stage, row]))
  let weighted = 0
  let counted = 0

  for (const stage of stages) {
    const row = measured.get(stage.source.externalId)
    // A phase with nothing recorded against it counts as nothing done rather
    // than being left out. Leaving it out would divide by a smaller total and
    // report a project further along than anything measured says it is.
    weighted += stage.weightPercent * (row?.progress ?? 0)
    counted += row?.items ?? 0
  }

  return [{
    key: 'progress_ratio',
    // Divided by the weight actually present rather than by a hundred, so a
    // plan whose phases do not add up is reported in proportion instead of
    // systematically low.
    value: round(weighted / totalWeight / 100),
    // How much work the figure was built from. Below `tasks_total` means
    // some work sits under a phase id that no stored phase matches, and is
    // therefore counted nowhere.
    sampleSize: counted
  }]
}

/**
 * How far the work in each phase has got, 0-100, by the phase's own id.
 * Shared with the agent's stage tool, so the two cannot disagree.
 */
export async function stageProgress (
  tasks: CoreTasks,
  scope: ConnectionScope
): Promise<{ stage: string | null; progress: number; items: number }[]> {
  const rows = await tasks.aggregate([
    { $match: activeTasks(scope) },
    {
      $group: {
        // The phase a piece of work sits in, named by its id so that
        // renaming one does not split its figure in two.
        _id: '$source.containerExternalId',
        // Finished work counts as finished whatever figure came with it, and
        // work with no figure counts as nothing done.
        //
        // The status has to be read, not just the number: a provider with no
        // percentage field at all — Jira, Planner — reports nothing against
        // every issue it has, and taking those at face value would leave a
        // project whose every issue is closed reading as nought per cent for
        // ever. Where both are given they agree; where they disagree, being
        // finished is the stronger statement.
        progress: {
          $avg: {
            $cond: [{ $eq: ['$status', 'done'] }, 100, { $ifNull: ['$progress', 0] }]
          }
        },
        items: { $sum: 1 }
      }
    }
  ])

  return rows.map((row) => ({ stage: (row._id as string | null) ?? null, progress: row.progress, items: row.items }))
}
