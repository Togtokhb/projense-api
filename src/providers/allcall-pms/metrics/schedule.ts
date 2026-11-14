import { Measurement } from '../../types'
import { round } from '../../../shared/math'
import { Models } from '../models'
import { ConnectionScope } from './scope'

/** One day, used to read a finish date as the whole of that day. */
const DAY_MS = 86_400_000

/**
 * How far through the plan the project should be by now.
 *
 * Where the phases carry their own dates, each one contributes its weight in
 * proportion to how much of its own calendar has passed. That is a different
 * question from how much of the project's calendar has passed, and a sharper
 * one: short early phases can hold a third of the value, so a plan can be a
 * tenth of the way through the year and already owe a quarter of the work.
 *
 * Without those dates it falls back to the project's own span, which is the
 * same question answered with what there is rather than no answer at all.
 * `sampleSize` says which of the two happened: the number of phases behind the
 * figure, or nothing when the whole project stood in for them.
 */
async function expectedProgress (
  models: Models,
  scope: ConnectionScope,
  at: Date,
  project: { startDate?: Date; targetDate?: Date } | null
): Promise<{ value: number; stages?: number } | undefined> {
  const stages = await models.Stage.find(
    { ...scope, missingSince: { $exists: false } },
    { weightPercent: 1, startDate: 1, finishDate: 1 }
  )

  const dated = stages.filter((stage) => stage.startDate && stage.finishDate)
  const totalWeight = dated.reduce((sum, stage) => sum + stage.weightPercent, 0)

  // Every phase or none of them. Weighing the dated ones against a total that
  // leaves the rest out would report a project further along than it is, and
  // the gap would widen with every phase the source forgot to date.
  if (dated.length > 0 && dated.length === stages.length && totalWeight > 0) {
    let points = 0

    for (const stage of dated) {
      const from = stage.startDate!.getTime()
      // The finish date is the last day of the phase, not the moment it ends.
      const to = stage.finishDate!.getTime() + DAY_MS
      const elapsed = to > from ? (at.getTime() - from) / (to - from) : (at.getTime() >= to ? 1 : 0)

      points += stage.weightPercent * Math.min(1, Math.max(0, elapsed))
    }

    return { value: round(points / totalWeight), stages: dated.length }
  }

  if (!project?.startDate || !project?.targetDate) return undefined

  const span = project.targetDate.getTime() - project.startDate.getTime()
  if (span <= 0) return undefined

  const elapsed = at.getTime() - project.startDate.getTime()

  return { value: round(Math.min(1, Math.max(0, elapsed / span))) }
}

/**
 * How far through the plan the project should be, against how far it is.
 * Nothing at all when neither the phases nor the project are dated: an
 * expectation of nought would read as a project that owes nothing yet.
 */
export async function scheduleMeasurements (
  models: Models,
  scope: ConnectionScope,
  at: Date,
  project: { startDate?: Date; targetDate?: Date },
  actual: number
): Promise<Measurement[]> {
  const expected = await expectedProgress(models, scope, at, project)
  if (!expected) return []

  return [
    { key: 'expected_progress_ratio', value: expected.value, sampleSize: expected.stages },
    { key: 'schedule_variance', value: round(actual - expected.value) }
  ]
}
