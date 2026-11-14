import { AuditSink } from '../audit/audit.service'
import { isStale } from './freshness'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { encryptJson, keyRing } from '../../shared/crypto'
import { parseAllowList } from '../../shared/url-guard'
import { CachedToken, ProviderConfigError, ProviderRole } from '../../providers/types'
import { Provider, providerDefinition } from '../../providers/registry'
import { Integration } from './integration.model'
import { CreateIntegrationBody, ListSyncRunsQuery, ScheduleBody, UpdateIntegrationBody } from './integration.schema'
import { buildAdapter } from './sync/sync.service'
import { isDuplicateKeyOn } from '../../shared/mongo-errors'

const ROLE_NAMES: Record<ProviderRole, string> = {
  tasks: 'task system',
  code: 'code repository'
}

function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('Integration not found')
  return new Types.ObjectId(id)
}

/** Shapes a connection for the API, leaving every secret behind. */
function toResponse (integration: Integration, timeZone: string) {
  return {
    id: integration._id.toHexString(),
    projectId: integration.projectId.toHexString(),
    provider: integration.provider,
    role: integration.role,
    name: integration.name,
    config: integration.config,
    credentialHint: integration.credentialHint,
    status: integration.status,
    lastSyncAt: integration.lastSyncAt?.toISOString() ?? null,
    lastSuccessfulSyncAt: integration.lastSuccessfulSyncAt?.toISOString() ?? null,
    // The judgement, not the arithmetic: one threshold for the product, so a
    // screen and a verdict cannot disagree about the same connection.
    stale: isStale([integration]),
    lastError: integration.lastError?.message
      ? { message: integration.lastError.message, at: integration.lastError.at.toISOString() }
      : null,
    stats: integration.stats,
    schedule: {
      enabled: integration.schedule.enabled,
      hourLocal: integration.schedule.hourLocal,
      minuteLocal: integration.schedule.minuteLocal,
      // The hour means nothing without the zone it is read in.
      timeZone,
      lastRunLocalDate: integration.schedule.lastRunLocalDate ?? null,
      lastRunAt: integration.schedule.lastRunAt?.toISOString() ?? null,
      attemptsToday: integration.schedule.attemptsToday ?? 0,
      nextAttemptAt: integration.schedule.nextAttemptAt?.toISOString() ?? null
    },
    syncing: integration.syncingSince !== undefined,
    createdAt: integration.createdAt.toISOString(),
    updatedAt: integration.updatedAt.toISOString()
  }
}

/** Turns a provider's own validation failure into a 400 rather than a 500. */
async function validated<T> (fastify: FastifyInstance, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof ProviderConfigError) throw fastify.httpErrors.badRequest(err.message)
    throw err
  }
}

/** The internal addresses this deployment is permitted to call. */
function allowedHosts (fastify: FastifyInstance): string[] {
  return parseAllowList(fastify.config.OUTBOUND_ALLOWED_HOSTS)
}

/**
 * Verifies that the credentials actually work before they are stored, so a
 * connection never exists in a state that has never been proven to log in. The
 * token obtained here is returned so it can be cached: the first sync then does
 * not have to log in again.
 */
async function assertProviderReachable (
  fastify: FastifyInstance,
  provider: Provider,
  config: Record<string, unknown>,
  credentials: Record<string, unknown>
): Promise<CachedToken | undefined> {
  let issued: CachedToken | undefined

  try {
    await providerDefinition(provider)
      .createClient({ config, credentials, onToken: (token) => { issued = token } })
      .testConnection()
  } catch (err) {
    // The upstream message is logged but not returned: it distinguishes a
    // refused connection from a wrong password from an unknown path, which is
    // enough to map a network from outside.
    fastify.log.warn({ err, provider }, 'provider connection check failed')
    throw fastify.httpErrors.badRequest(
      'Could not connect to the provider. Check the address and the credentials'
    )
  }

  return issued
}

/** Wraps a provider token in the encrypted shape stored on the connection. */
function tokenCacheOf (fastify: FastifyInstance, token?: CachedToken) {
  if (!token) return undefined
  const ring = keyRing(fastify.config.CREDENTIAL_KEY)
  return { ...encryptJson(ring, token.token), expiresAt: token.expiresAt }
}

export async function createIntegration (
  fastify: FastifyInstance,
  orgId: string,
  body: CreateIntegrationBody
) {
  const projectId = Types.ObjectId.isValid(body.projectId)
    ? new Types.ObjectId(body.projectId)
    : undefined
  const project = projectId && await fastify.models.Project.exists({ _id: projectId, orgId })
  if (!project) throw fastify.httpErrors.badRequest('Unknown project')

  const definition = providerDefinition(body.provider)
  const config = await validated(fastify, () =>
    definition.validateConfig(body.config as Record<string, unknown>, allowedHosts(fastify)))
  const credentials = await validated(fastify, () =>
    definition.validateCredentials(body.credentials as Record<string, unknown>))

  const token = await assertProviderReachable(fastify, body.provider, config, credentials)

  const ring = keyRing(fastify.config.CREDENTIAL_KEY)

  try {
    const integration = await fastify.models.Integration.create({
      orgId,
      projectId,
      provider: body.provider,
      role: definition.role,
      name: body.name,
      config,
      credentials: encryptJson(ring, credentials),
      credentialHint: definition.describeCredentials(credentials),
      tokenCache: tokenCacheOf(fastify, token),
      stats: {}
    })

    return toResponse(integration, fastify.config.TIMEZONE)
  } catch (err) {
    if (isDuplicateKeyOn(err, 'role')) {
      throw fastify.httpErrors.conflict(`A ${ROLE_NAMES[definition.role]} is already connected to the project`)
    }
    throw err
  }
}

/**
 * Changes the name, the configuration, the credentials or the enabled state.
 * Whenever the configuration or credentials change they are proven again, and a
 * cached token from the previous credentials is discarded.
 */
export async function updateIntegration (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  body: UpdateIntegrationBody
) {
  const integration = await fastify.models.Integration
    .findOne({ _id: toObjectId(fastify, id), orgId })
    .select('+credentials')
  if (!integration) throw fastify.httpErrors.notFound('Integration not found')

  const definition = providerDefinition(integration.provider)
  const changes: Record<string, unknown> = {}
  const unset: Record<string, string> = {}

  if (body.name) changes.name = body.name
  if (body.status) changes.status = body.status

  const credentialsChanged = body.credentials !== undefined
  const configChanged = body.config !== undefined

  if (configChanged || credentialsChanged) {
    const config = configChanged
      ? await validated(fastify, () =>
        definition.validateConfig(body.config as Record<string, unknown>, allowedHosts(fastify)))
      : integration.config

    if (!credentialsChanged) {
      throw fastify.httpErrors.badRequest('Credentials must be supplied when the configuration changes')
    }

    const credentials = await validated(fastify, () =>
      definition.validateCredentials(body.credentials as Record<string, unknown>))

    const token = await assertProviderReachable(fastify, integration.provider, config, credentials)

    const ring = keyRing(fastify.config.CREDENTIAL_KEY)
    changes.config = config
    changes.credentials = encryptJson(ring, credentials)
    changes.credentialHint = definition.describeCredentials(credentials)
    // New credentials have just passed a login, which clears an error. They do
    // not undo a disable: that was a decision to stop syncing, and changing the
    // password is often what somebody does while it is stopped.
    changes.status = body.status ?? (integration.status === 'disabled' ? 'disabled' : 'connected')

    // The previous token belonged to the previous credentials; the one just
    // issued replaces it.
    const cache = tokenCacheOf(fastify, token)
    if (cache) changes.tokenCache = cache
    else unset.tokenCache = ''
  }

  const updated = await fastify.models.Integration.findOneAndUpdate(
    { _id: integration._id, orgId },
    { ...changes, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    { returnDocument: 'after', runValidators: true }
  )

  return toResponse(updated!, fastify.config.TIMEZONE)
}

/**
 * Disconnects a provider: the connection and its buffered payloads are removed,
 * while the sync history is kept as a record of what ran.
 */
/**
 * Disconnects a provider.
 *
 * The buffered payloads go, since nothing can replay them any more. What the
 * provider stored from them stays, marked as no longer arriving — the same
 * treatment a record gets when the source stops returning it — so the history
 * behind past measurements is still there.
 *
 * Deleting them instead would also mean that reconnecting the same provider
 * produced a second copy of everything, under a new connection id.
 */
export async function deleteIntegration (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  audit: AuditSink = () => {}
) {
  const integrationId = toObjectId(fastify, id)
  const integration = await fastify.models.Integration.findOne({ _id: integrationId, orgId })
  if (!integration) throw fastify.httpErrors.notFound('Integration not found')

  const [removed, marked] = await Promise.all([
    fastify.models.RawEvent.deleteMany({ orgId, integrationId }),
    fastify.providers[integration.provider]
      .disconnect({ orgId: integration.orgId, integrationId }, new Date())
  ])

  await fastify.models.Integration.deleteOne({ _id: integrationId, orgId })

  // Named here because the reply cannot be: once the connection is gone, this
  // entry is the only record of which one it was.
  audit({ resource: { id: integrationId, name: integration.name } })

  fastify.log.info({ integrationId: id, orgId, marked }, 'integration disconnected')

  return {
    deleted: true,
    rawEventsRemoved: removed.deletedCount ?? 0,
    // The response predates providers having records of their own; what it
    // names is what AllCall marks.
    tasksMarkedMissing: marked.tasks ?? 0,
    actionsMarkedMissing: marked.actions ?? 0
  }
}

export async function listIntegrations (fastify: FastifyInstance, orgId: string) {
  const integrations = await fastify.models.Integration.find({ orgId }).sort({ createdAt: -1 })

  return { items: integrations.map((integration) => toResponse(integration, fastify.config.TIMEZONE)), total: integrations.length }
}

export async function getIntegration (fastify: FastifyInstance, orgId: string, id: string) {
  const integration = await fastify.models.Integration
    .findOne({ _id: toObjectId(fastify, id), orgId })

  if (!integration) throw fastify.httpErrors.notFound('Integration not found')

  return toResponse(integration, fastify.config.TIMEZONE)
}

/**
 * Attempts a provider login. A failure is reported as a result rather than an
 * error: "these credentials no longer work" is a normal answer to this question.
 *
 * A disabled connection can be tested — that is how new credentials get
 * checked before it is switched back on — but testing does not switch it on.
 * Disabling is an administrator's decision to stop syncing, and a passing
 * test is not a decision to start again.
 */
export async function testIntegration (fastify: FastifyInstance, orgId: string, id: string) {
  const integration = await fastify.models.Integration
    .findOne({ _id: toObjectId(fastify, id), orgId })
    .select('+credentials +tokenCache')

  if (!integration) throw fastify.httpErrors.notFound('Integration not found')

  const disabled = integration.status === 'disabled'

  try {
    await buildAdapter(fastify, integration).testConnection()
    await fastify.models.Integration.updateOne(
      { _id: integration._id },
      { ...(disabled ? {} : { status: 'connected' }), $unset: { lastError: '' } }
    )
    return { ok: true, message: 'Connection succeeded' }
  } catch (err) {
    const message = (err as Error).message
    await fastify.models.Integration.updateOne(
      { _id: integration._id },
      { ...(disabled ? {} : { status: 'error' }), lastError: { message, at: new Date() } }
    )
    return { ok: false, message }
  }
}

export async function listSyncRuns (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  query: ListSyncRunsQuery = {}
) {
  const integrationId = toObjectId(fastify, id)
  const exists = await fastify.models.Integration.exists({ _id: integrationId, orgId })
  if (!exists) throw fastify.httpErrors.notFound('Integration not found')

  const limit = query.limit ?? 20
  const offset = query.offset ?? 0
  const filter = { orgId, integrationId }

  const [runs, total] = await Promise.all([
    fastify.models.SyncRun
      .find(filter)
      .sort({ startedAt: -1 })
      .skip(offset)
      .limit(limit),
    fastify.models.SyncRun.countDocuments(filter)
  ])

  return {
    items: runs.map((run) => ({
      id: run._id.toHexString(),
      trigger: run.trigger,
      status: run.status,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
      durationMs: run.durationMs ?? null,
      counts: run.counts,
      errors: run.errors.map((error) => ({ scope: error.scope, message: error.message })),
      warnings: (run.warnings ?? []).map((warning) => ({
        scope: warning.scope,
        message: warning.message
      }))
    })),
    total,
    limit,
    offset
  }
}

/**
 * Sets when the daily sync runs. Changing the time clears any retry that was
 * pending, so a new schedule starts from a clean slate rather than inheriting
 * the previous one's backoff.
 */
export async function updateSchedule (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  body: ScheduleBody
) {
  const integration = await fastify.models.Integration.findOneAndUpdate(
    { _id: toObjectId(fastify, id), orgId },
    {
      $set: {
        'schedule.enabled': body.enabled,
        'schedule.hourLocal': body.hourLocal,
        'schedule.minuteLocal': body.minuteLocal,
        'schedule.attemptsToday': 0
      },
      $unset: { 'schedule.nextAttemptAt': '', 'schedule.attemptsLocalDate': '' }
    },
    { returnDocument: 'after', runValidators: true }
  )

  if (!integration) throw fastify.httpErrors.notFound('Integration not found')

  return toResponse(integration, fastify.config.TIMEZONE).schedule
}
