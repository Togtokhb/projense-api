import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { decryptJson, encryptJson, keyRing } from '../../../shared/crypto'
import { CachedToken, ProviderClient, ProviderError, ProviderRecord } from '../../../providers/types'
import { providerDefinition } from '../../../providers/registry'
import { parseAllowList } from '../../../shared/url-guard'
import { SyncStatus } from './sync-run.model'
import { claimSync, releaseSync } from './lock.service'
import { evaluateHealth } from '../../health/health.service'
import { detectInsights } from '../../insights/insight.service'
import { notifyAfterSync } from '../../alerts/sync-events.service'
import { collectMetrics } from '../../metrics/collector.service'
import { Integration } from '../integration.model'

/**
 * Builds the adapter for a connection, decrypting its credentials and cached
 * token and persisting any token the adapter obtains.
 */
export function buildAdapter (
  fastify: FastifyInstance,
  integration: Integration
): ProviderClient {
  const ring = keyRing(fastify.config.CREDENTIAL_KEY)
  const credentials = decryptJson<Record<string, unknown>>(ring, integration.credentials)

  const cachedToken = integration.tokenCache
    ? {
        token: decryptJson<string>(ring, integration.tokenCache),
        expiresAt: integration.tokenCache.expiresAt
      }
    : undefined

  return providerDefinition(integration.provider).createClient({
    config: integration.config,
    credentials,
    cachedToken,
    onToken: async (token: CachedToken) => {
      await fastify.models.Integration.updateOne(
        { _id: integration._id },
        { tokenCache: { ...encryptJson(ring, token.token), expiresAt: token.expiresAt } }
      )
    }
  })
}

/**
 * Runs one sync of a connection: the provider fetches and stores its records,
 * the payloads are kept unchanged so a mapping change can be replayed against
 * what was already collected, and the project is measured and judged.
 *
 * A failure on one task does not fail the run: the outcome is `partial` and the
 * failing scope is recorded, because losing 23 tasks over one bad record would
 * be worse than an incomplete snapshot.
 */
export async function runSync (
  fastify: FastifyInstance,
  orgId: string,
  integrationId: string,
  trigger: 'manual' | 'scheduled' = 'manual'
) {
  // Checked here as everywhere else: an id that is not an ObjectId would
  // otherwise raise a cast error, which Fastify reports as a 500 carrying the
  // internal model and field names.
  if (!Types.ObjectId.isValid(integrationId)) {
    throw fastify.httpErrors.notFound('Integration not found')
  }

  const integration = await fastify.models.Integration
    .findOne({ _id: integrationId, orgId })
    .select('+credentials +tokenCache')

  if (!integration) throw fastify.httpErrors.notFound('Integration not found')
  if (integration.status === 'disabled') {
    throw fastify.httpErrors.conflict('Integration is disabled')
  }

  const claim = await claimSync(fastify, integration._id, integration.orgId)
  if (!claim) {
    throw fastify.httpErrors.conflict('A sync is already running for this integration')
  }

  const startedAt = new Date()
  const run = await fastify.models.SyncRun.create({
    orgId: integration.orgId,
    projectId: integration.projectId,
    integrationId: integration._id,
    trigger,
    status: 'running',
    startedAt
  })

  type Note = { scope: string; message: string }

  const errors: Note[] = []
  // Something incomplete rather than failed: a record the mapping cannot read
  // is a gap in what was collected, and treating it as a failure would leave a
  // connection looking permanently unhealthy.
  const warnings: Note[] = []
  // Counts are provider-specific: the provider reports what it collected and
  // the keys are taken as they are, so a provider that returns comments or pull
  // requests needs no change here.
  const counts: Record<string, number> = { tasks: 0 }

  let status: SyncStatus = 'failed'
  let retryable = true

  try {
    // Checked again, here rather than only when the connection was configured.
    // A name resolves at the moment it is looked up: one that pointed somewhere
    // harmless the day an administrator saved it can point at the metadata
    // service by the time a sync runs, and nothing about the stored
    // configuration would have changed. Asking the provider to validate its own
    // config re-runs the address guard without this file knowing which field
    // holds a URL.
    //
    // It narrows the window rather than closing it: a name can still move
    // between this check and the request itself.
    await providerDefinition(integration.provider)
      .validateConfig(integration.config, parseAllowList(fastify.config.OUTBOUND_ALLOWED_HOSTS))

    const outcome = await fastify.providers[integration.provider].sync({
      orgId: integration.orgId,
      projectId: integration.projectId,
      integrationId: integration._id,
      syncRunId: run._id,
      client: buildAdapter(fastify, integration),
      // A failure here is a warning: the payloads are in memory, so the
      // provider can still store its records.
      storeRaw: async (records) => {
        try {
          await storeRaw(fastify, integration, run._id, records)
        } catch (err) {
          warnings.push({ scope: 'raw', message: (err as Error).message })
          fastify.log.warn({ err, integrationId }, 'payloads could not be buffered')
        }
      }
    })

    Object.assign(counts, outcome.counts)
    warnings.push(...outcome.warnings)
    errors.push(...outcome.errors)

    try {
      // Measured after the records are written, so the day's numbers describe
      // what was just collected.
      const metrics = await collectMetrics(fastify, {
        orgId: integration.orgId,
        projectId: integration.projectId,
        syncRunId: run._id
      })
      counts.metrics = metrics.metricsWritten
    } catch (err) {
      errors.push({ scope: 'metrics', message: (err as Error).message })
      fastify.log.error({ err, integrationId }, 'metric collection failed')
    }

    try {
      // The verdict comes last: it reads the measurements that were just taken.
      await evaluateHealth(fastify, {
        orgId: integration.orgId,
        projectId: integration.projectId,
        syncRunId: run._id
      })
    } catch (err) {
      errors.push({ scope: 'health', message: (err as Error).message })
      fastify.log.error({ err, integrationId }, 'health evaluation failed')
    }

    try {
      // What is worth telling somebody, based on everything that was just
      // measured and decided.
      await detectInsights(fastify, {
        orgId: integration.orgId,
        projectId: integration.projectId,
        syncRunId: run._id
      })
    } catch (err) {
      errors.push({ scope: 'insights', message: (err as Error).message })
      fastify.log.error({ err, integrationId }, 'insight detection failed')
    }

    status = errors.length === 0 ? 'success' : 'partial'
    retryable = false
  } catch (err) {
    const message = (err as Error).message
    errors.push({ scope: 'sync', message })
    status = 'failed'
    // Whether waiting and trying again could help. Wrong credentials or a bad
    // configuration will fail identically in two hours, and repeating them only
    // piles up failed logins in the customer's system.
    retryable = err instanceof ProviderError ? err.retryable : true

    fastify.log.error({ err, integrationId }, 'integration sync failed')
  } finally {
    // Bookkeeping sits outside the work it describes: a transient database
    // error while recording the outcome must not rewrite what actually
    // happened.
    try {
      await finishRun(fastify, run._id, status, startedAt, counts, errors, warnings)
      await recordConnectionOutcome(fastify, integration, status, counts, errors, trigger)
    } catch (err) {
      fastify.log.error({ err, integrationId }, 'sync outcome could not be recorded')
    }

    try {
      // Telling people comes after the outcome is known, and runs whether the
      // sync succeeded or not: a connection that stopped working is exactly the
      // thing somebody needs to hear about.
      //
      // A failure here is a warning: the data is collected and correct, only
      // the message did not go out.
      await notifyAfterSync(fastify, integration, {
        status,
        errorMessage: errors[0]?.message
      })
    } catch (err) {
      warnings.push({ scope: 'notify', message: (err as Error).message })
      fastify.log.error({ err, integrationId }, 'alerts could not be dispatched')

      // The run was already written, so the warning is added to it separately.
      await fastify.models.SyncRun.updateOne(
        { _id: run._id },
        { $push: { warnings: { scope: 'notify', message: (err as Error).message } } }
      ).catch(() => {})
    }

    await releaseSync(fastify, integration._id, claim)
  }

  return { runId: run._id.toHexString(), status, counts, errors, warnings, retryable }
}

/**
 * Writes the outcome onto the connection.
 *
 * `lastSuccessfulSyncAt` moves only when every stage completed: it is what the
 * data-freshness signal reads, and a connection whose records have not been
 * stored for a week must not look as though it were read this morning.
 */
async function recordConnectionOutcome (
  fastify: FastifyInstance,
  integration: Integration,
  status: SyncStatus,
  counts: Record<string, number>,
  errors: { scope: string; message: string }[],
  trigger: 'manual' | 'scheduled'
): Promise<void> {
  const finishedAt = new Date()

  const changes: Record<string, unknown> = {
    status: status === 'failed' ? 'error' : 'connected',
    lastSyncAt: finishedAt,
    stats: counts
  }

  const unset: Record<string, string> = {}

  if (status === 'success') {
    changes.lastSuccessfulSyncAt = finishedAt
    unset.lastError = ''
  } else {
    // Partial and failed both leave the reason in place, so the Integrations
    // view shows something is wrong without anyone having to open the run.
    changes.lastError = { message: errors[0]?.message ?? 'The sync did not complete', at: finishedAt }
  }

  if (trigger === 'manual' && status === 'success') {
    // A run by hand clears the backoff without taking the day.
    //
    // The two are separate claims. A backoff says this connection is broken
    // and asks the scheduler to wait; a sync that has just succeeded proves it
    // is not, and leaving the wait in place would delay a run for a reason
    // that no longer holds.
    //
    // The day is a different matter. `lastRunLocalDate` says the scheduled run
    // has happened, and a scheduled time is chosen for what it captures —
    // 23:00 is the state at the end of the day, which a refresh at three in
    // the afternoon does not stand in for. So the schedule keeps its own
    // record of itself, and the connection's `lastSyncAt` is where a run by
    // hand is written down.
    changes['schedule.attemptsToday'] = 0
    unset['schedule.nextAttemptAt'] = ''
    unset['schedule.attemptsLocalDate'] = ''
  }

  await fastify.models.Integration.updateOne(
    { _id: integration._id },
    { ...changes, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) }
  )
}

/** How many payloads go into one insert. */
const RAW_BATCH_SIZE = 200

/**
 * Buffers the payloads, one document per record.
 *
 * A single document holding the whole response would exceed the 16 MB limit on
 * a few thousand tasks, and the failure would come before anything was
 * stored. Per record also gives the index on `externalId` something to do.
 *
 * Overwritten rather than appended. A replay needs what the provider says now,
 * and appending stored a task nobody had touched in a month once for every
 * morning it was read. Nothing had to be looked up to decide that: writing the
 * same payload over itself costs one write either way, and the record that
 * stops arriving is simply never touched again — its `fetchedAt` stops moving
 * and the expiry takes it.
 */
async function storeRaw (
  fastify: FastifyInstance,
  integration: Integration,
  syncRunId: Types.ObjectId,
  tasks: ProviderRecord[]
) {
  const fetchedAt = new Date()

  const operations = tasks.map((task) => ({
    updateOne: {
      filter: {
        orgId: integration.orgId,
        integrationId: integration._id,
        kind: 'task' as const,
        externalId: task.externalKey
      },
      update: { $set: { payload: task.raw, fetchedAt, syncRunId } },
      upsert: true
    }
  }))

  for (let index = 0; index < operations.length; index += RAW_BATCH_SIZE) {
    await fastify.models.RawEvent.bulkWrite(
      operations.slice(index, index + RAW_BATCH_SIZE) as never[],
      { ordered: false }
    )
  }
}

async function finishRun (
  fastify: FastifyInstance,
  runId: Types.ObjectId,
  status: SyncStatus,
  startedAt: Date,
  counts: Record<string, number>,
  errors: { scope: string; message: string }[],
  warnings: { scope: string; message: string }[]
) {
  const finishedAt = new Date()
  await fastify.models.SyncRun.updateOne(
    { _id: runId },
    {
      status,
      finishedAt,
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      counts,
      // Kept bounded: many records failing at once must not produce a document
      // too large to write.
      errors: errors.slice(0, 50),
      warnings: warnings.slice(0, 50)
    }
  )
}
