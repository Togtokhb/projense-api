import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { HumanMessage } from '@langchain/core/messages'
import { LlmProvider } from './providers/types'
import { llmProviderDefinition } from './providers/registry'
import { decryptJson, keyRing } from '../../shared/crypto'

export interface ModelRequest {
  provider: LlmProvider;
  model: string;
  apiKey: string;
}

/**
 * Builds the chat model for a request.
 *
 * Kept behind a replaceable factory so tests run against a stand-in: the
 * summary path — tool calls, validation, persistence — has to be testable
 * without a network call or a key.
 */
export type ChatModelFactory = (request: ModelRequest) => BaseChatModel | Promise<BaseChatModel>

let override: ChatModelFactory | undefined

/** Used by tests to supply a model that answers without a network call. */
export function setChatModelFactory (factory: ChatModelFactory | undefined): void {
  override = factory
}

export async function createChatModel (request: ModelRequest): Promise<BaseChatModel> {
  if (override) return override(request)
  return llmProviderDefinition(request.provider).create({
    model: request.model,
    apiKey: request.apiKey
  })
}

export interface ResolvedLlm extends ModelRequest {
  llmId: Types.ObjectId;
}

/**
 * Finds the connection a project should use.
 *
 * A project names its connection or has none: there is no organization-wide
 * fallback, because quietly spending an organization's budget on a model it did
 * not choose is worse than saying nothing was chosen.
 */
export async function resolveLlm (
  fastify: FastifyInstance,
  orgId: Types.ObjectId,
  llmId?: Types.ObjectId
): Promise<ResolvedLlm> {
  if (!llmId) {
    throw fastify.httpErrors.serviceUnavailable(
      'No model is selected for this project. An administrator can connect one, ' +
      'and a manager can select it for the project'
    )
  }

  const connection = await fastify.models.Llm
    .findOne({ _id: llmId, orgId })
    .select('+credentials')

  if (!connection) {
    throw fastify.httpErrors.serviceUnavailable(
      'The model this project was using is no longer connected'
    )
  }

  if (connection.status !== 'active') {
    throw fastify.httpErrors.serviceUnavailable('The model connection is disabled')
  }

  const ring = keyRing(fastify.config.CREDENTIAL_KEY)
  const { apiKey } = decryptJson<{ apiKey: string }>(ring, connection.credentials)

  return {
    llmId: connection._id,
    provider: connection.provider,
    model: connection.model,
    apiKey
  }
}

/**
 * Proves a key works before it is stored.
 *
 * A single token is enough, and costs effectively nothing. Without it, a
 * mistyped key is only discovered when a report is due.
 */
export async function verifyCredentials (request: ModelRequest): Promise<void> {
  const model = await createChatModel(request)
  await model.invoke([new HumanMessage('ping')])
}
