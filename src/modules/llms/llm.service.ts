import { AuditSink } from '../audit/audit.service'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { LLM_PROVIDERS, LlmProvider } from './providers/types'
import { providerMessage } from './providers/provider-error'
import { llmProviderDefinition } from './providers/registry'
import { decryptJson, encryptJson, maskTail, keyRing } from '../../shared/crypto'
import { verifyCredentials } from './resolve'
import { Llm } from './llm.model'
import { CreateLlmBody, UpdateLlmBody } from './llm.schema'
import { isDuplicateKeyOn } from '../../shared/mongo-errors'

function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw fastify.httpErrors.notFound('Model connection not found')
  return new Types.ObjectId(id)
}

/** Shapes a connection for the API. The key has no representation here. */
function toResponse (connection: Llm, usedByProjects: number) {
  return {
    id: connection._id.toHexString(),
    provider: connection.provider,
    label: llmProviderDefinition(connection.provider).label,
    model: connection.model,
    credentialHint: connection.credentialHint,
    status: connection.status,
    lastTestedAt: connection.lastTestedAt?.toISOString() ?? null,
    lastError: connection.lastError?.message
      ? { message: connection.lastError.message, at: connection.lastError.at.toISOString() }
      : null,
    usedByProjects,
    createdAt: connection.createdAt.toISOString(),
    updatedAt: connection.updatedAt.toISOString()
  }
}

/**
 * Proves a key works before it is stored.
 *
 * A single token costs effectively nothing, and without it a mistyped key is
 * only discovered when a report is due — which is exactly when nobody is
 * watching.
 */
async function assertKeyWorks (
  fastify: FastifyInstance,
  request: { provider: LlmProvider; model: string; apiKey: string }
) {
  try {
    await verifyCredentials(request)
  } catch (err) {
    throw fastify.httpErrors.badRequest(
      `The provider rejected these details: ${providerMessage(err)}`
    )
  }
}

export async function createLlmConnection (
  fastify: FastifyInstance,
  orgId: string,
  body: CreateLlmBody
) {
  const definition = llmProviderDefinition(body.provider)
  const model = body.model ?? definition.defaultModel

  await assertKeyWorks(fastify, { provider: body.provider, model, apiKey: body.apiKey })

  const ring = keyRing(fastify.config.CREDENTIAL_KEY)

  try {
    const connection = await fastify.models.Llm.create({
      orgId,
      provider: body.provider,
      model,
      credentials: encryptJson(ring, { apiKey: body.apiKey }),
      // The end of the key, which is the part that identifies it: every key
      // from one provider starts the same way.
      credentialHint: maskTail(body.apiKey),
      lastTestedAt: new Date()
    })

    return toResponse(connection, 0)
  } catch (err) {
    if (isDuplicateKeyOn(err, 'model')) {
      throw fastify.httpErrors.conflict('This provider and model are already connected')
    }
    throw err
  }
}

export async function listLlmConnections (fastify: FastifyInstance, orgId: string) {
  const connections = await fastify.models.Llm.find({ orgId }).sort({ createdAt: -1 })
  const usage = await projectCounts(fastify, orgId, connections.map((connection) => connection._id))

  return {
    items: connections.map((connection) =>
      toResponse(connection, usage.get(connection._id.toHexString()) ?? 0)),
    total: connections.length
  }
}

export async function getLlmConnection (fastify: FastifyInstance, orgId: string, id: string) {
  const connection = await fastify.models.Llm.findOne({ _id: toObjectId(fastify, id), orgId })
  if (!connection) throw fastify.httpErrors.notFound('Model connection not found')

  const usage = await projectCounts(fastify, orgId, [connection._id])

  return toResponse(connection, usage.get(connection._id.toHexString()) ?? 0)
}

/**
 * Changes the model, the key or the enabled state. A new key is proven the same
 * way a new connection is.
 */
export async function updateLlmConnection (
  fastify: FastifyInstance,
  orgId: string,
  id: string,
  body: UpdateLlmBody
) {
  const connection = await fastify.models.Llm
    .findOne({ _id: toObjectId(fastify, id), orgId })
    .select('+credentials')
  if (!connection) throw fastify.httpErrors.notFound('Model connection not found')

  const changes: Record<string, unknown> = {}
  const model = body.model ?? connection.model

  if (body.apiKey) {
    await assertKeyWorks(fastify, { provider: connection.provider, model, apiKey: body.apiKey })

    const ring = keyRing(fastify.config.CREDENTIAL_KEY)
    changes.credentials = encryptJson(ring, { apiKey: body.apiKey })
    changes.credentialHint = maskTail(body.apiKey)
    changes.lastTestedAt = new Date()
  } else if (body.model && body.model !== connection.model) {
    // A key that works for one model may not be entitled to another.
    const ring = keyRing(fastify.config.CREDENTIAL_KEY)
    const { apiKey } = decryptJson<{ apiKey: string }>(ring, connection.credentials)

    await assertKeyWorks(fastify, { provider: connection.provider, model, apiKey })
    changes.lastTestedAt = new Date()
  }

  if (body.model) changes.model = body.model
  if (body.status) changes.status = body.status

  const updated = await fastify.models.Llm.findOneAndUpdate(
    { _id: connection._id, orgId },
    { ...changes, $unset: { lastError: '' } },
    { returnDocument: 'after', runValidators: true }
  )

  const usage = await projectCounts(fastify, orgId, [connection._id])

  return toResponse(updated!, usage.get(connection._id.toHexString()) ?? 0)
}

/**
 * Removes a connection, unless projects are using it.
 *
 * Silently leaving those projects without a model would show up as a failed
 * report days later, so the refusal says how many there are.
 *
 * How many, and not which: an organization tends to connect one model and
 * point everything at it, so the list would usually be every project it has —
 * unreadable in the message this becomes, and already on the screen that shows
 * the connection.
 */
export async function deleteLlmConnection (fastify: FastifyInstance, orgId: string, id: string, audit: AuditSink = () => {}) {
  const llmId = toObjectId(fastify, id)
  const connection = await fastify.models.Llm.findOne({ _id: llmId, orgId })
  if (!connection) throw fastify.httpErrors.notFound('Model connection not found')

  const inUse = await fastify.models.Project.countDocuments({ orgId, llmId })

  if (inUse > 0) {
    throw fastify.httpErrors.conflict(`Still used by ${inUse} project(s)`)
  }

  await fastify.models.Llm.deleteOne({ _id: llmId, orgId })

  // The reply says only that it worked, so the name has to be handed over
  // here: once the row is gone this entry is the only thing that knows which
  // connection it was.
  // A connection is known by the model it reaches, not by a name:
  // there is no name field, and "claude / opus" is what a reader recognises.
  audit({ resource: { id: llmId, name: `${connection.provider} / ${connection.model}` } })

  return { deleted: true }
}

/**
 * Asks the provider whether the stored key still works. Reported as a result
 * rather than an error: "this key no longer works" is a normal answer.
 */
export async function testLlmConnection (fastify: FastifyInstance, orgId: string, id: string) {
  const connection = await fastify.models.Llm
    .findOne({ _id: toObjectId(fastify, id), orgId })
    .select('+credentials')
  if (!connection) throw fastify.httpErrors.notFound('Model connection not found')

  const ring = keyRing(fastify.config.CREDENTIAL_KEY)
  const { apiKey } = decryptJson<{ apiKey: string }>(ring, connection.credentials)

  try {
    await verifyCredentials({ provider: connection.provider, model: connection.model, apiKey })
    await fastify.models.Llm.updateOne(
      { _id: connection._id },
      { status: 'active', lastTestedAt: new Date(), $unset: { lastError: '' } }
    )
    return { ok: true, message: 'The provider accepted these details' }
  } catch (err) {
    // Stored as well as returned, so this is the sentence somebody will read
    // in the connection list days later.
    const message = providerMessage(err)

    await fastify.models.Llm.updateOne(
      { _id: connection._id },
      { lastError: { message, at: new Date() } }
    )
    return { ok: false, message }
  }
}

/** The providers this installation supports, for a connection form. */
export function llmCatalog () {
  return {
    items: LLM_PROVIDERS.map((provider) => {
      const definition = llmProviderDefinition(provider)
      return {
        provider,
        label: definition.label,
        defaultModel: definition.defaultModel,
        suggestedModels: definition.suggestedModels
      }
    })
  }
}

async function projectCounts (
  fastify: FastifyInstance,
  orgId: string,
  connectionIds: Types.ObjectId[]
): Promise<Map<string, number>> {
  if (connectionIds.length === 0) return new Map()

  const rows = await fastify.models.Project.aggregate([
    { $match: { orgId: new Types.ObjectId(orgId), llmId: { $in: connectionIds } } },
    { $group: { _id: '$llmId', count: { $sum: 1 } } }
  ])

  return new Map(rows.map((row) => [String(row._id), row.count as number]))
}
