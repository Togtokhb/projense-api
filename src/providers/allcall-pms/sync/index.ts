import { SyncContext, SyncOutcome } from '../../types'
import { Client } from '../records'
import { collectedPending, storeTasks } from './tasks'
import { storeStages } from './stages'
import { SyncTarget } from './target'

/**
 * One AllCall sync: fetch the plan, keep the payloads, then write the records,
 * check what was written, and store the phases.
 *
 * Fetching is the only step allowed to fail the run — nothing has been
 * collected until it succeeds. Each step after it fails on its own, so a
 * problem with the phases does not throw away the work that was stored.
 */
export async function syncPlan (
  target: SyncTarget,
  context: SyncContext<Client>
): Promise<SyncOutcome> {
  const { log, integrationId } = target
  const errors: SyncOutcome['errors'] = []
  // Something incomplete rather than failed: a record the mapping cannot read
  // is a gap in what was collected, and treating it as a failure would leave a
  // connection looking permanently unhealthy.
  const warnings: SyncOutcome['warnings'] = []

  const plan = await context.client.fetchPlan()
  const tasks = plan.tasks

  // The client reports what it collected per task, and the keys are simply
  // accumulated.
  const counts: Record<string, number> = { tasks: tasks.length }
  for (const task of tasks) {
    for (const [name, value] of Object.entries(task.counts)) {
      counts[name] = (counts[name] ?? 0) + value
    }
  }

  // Stored exactly as received, so a mapping fix can be replayed against what
  // was already collected instead of fetching it again.
  await context.storeRaw(tasks)

  const payloads = tasks.map((task) => task.raw)

  let storedOk = false
  try {
    const written = await storeTasks(target, context.syncRunId, payloads)
    Object.assign(counts, written)
    storedOk = true

    const skipped = written.tasksSkipped + written.actionsSkipped
    if (skipped > 0) {
      warnings.push({
        scope: 'tasks',
        message: `${plural(written.tasksSkipped, 'task', 'tasks')} and ` +
          `${plural(written.actionsSkipped, 'update', 'updates')} could not be mapped`
      })
    }
  } catch (err) {
    // Collected payloads are already stored, so storing the tasks can be retried
    // by running the sync again rather than losing the fetch.
    errors.push({ scope: 'tasks', message: (err as Error).message })
    log.error({ err, integrationId }, 'tasks could not be stored')
  }

  // Only once the records are written, since it reads them back. A failure
  // here is a warning: it is a check on what was stored, not part of storing
  // it, and the records are correct either way.
  if (storedOk) {
    try {
      const reported = counts.pendingReported
      const collected = await collectedPending(target)

      if (reported !== collected) {
        warnings.push({
          scope: 'tasks',
          message: `The source reports ${plural(reported, 'pending update', 'pending updates')}, ` +
            `${collected} ${collected === 1 ? 'was' : 'were'} collected`
        })
      }
    } catch (err) {
      warnings.push({
        scope: 'tasks',
        message: `Pending updates could not be compared: ${(err as Error).message}`
      })
      log.warn({ err, integrationId }, 'pending updates could not be compared')
    }
  }

  try {
    const stored = await storeStages(target, context.syncRunId, plan.stages ?? [])
    counts.stages = stored.stages
    counts.stagesMissing = stored.stagesMissing

    if (stored.duplicateStageNames.length > 0) {
      warnings.push({
        scope: 'stages',
        message: 'Phases share a name, so their weights cannot be told apart: ' +
          stored.duplicateStageNames.join(', ')
      })
    }

    if (stored.undatedStageNames.length > 0) {
      warnings.push({
        scope: 'stages',
        message: 'These phases arrived without the dates they had before, and are ' +
          'still being measured against the stored ones: ' +
          stored.undatedStageNames.join(', ')
      })
    }
  } catch (err) {
    // The weighted figure will be missing rather than wrong, and the work
    // itself is already stored, so this is not worth failing the run over.
    warnings.push({ scope: 'stages', message: (err as Error).message })
    log.warn({ err, integrationId }, 'phases could not be stored')
  }

  return { counts, warnings, errors }
}

function plural (count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}
