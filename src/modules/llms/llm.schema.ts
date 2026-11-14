import { Static, Type } from '@sinclair/typebox'
import { LLM_PROVIDERS } from './providers/types'

const ProviderEnum = Type.Union(LLM_PROVIDERS.map((provider) => Type.Literal(provider)))

export const CreateLlmBody = Type.Object({
  provider: ProviderEnum,
  /** Omitted means the provider's default. */
  model: Type.Optional(Type.String({ minLength: 2, maxLength: 100 })),
  apiKey: Type.String({ minLength: 8, maxLength: 400 })
}, { additionalProperties: false })
export type CreateLlmBody = Static<typeof CreateLlmBody>

export const UpdateLlmBody = Type.Object({
  model: Type.Optional(Type.String({ minLength: 2, maxLength: 100 })),
  apiKey: Type.Optional(Type.String({ minLength: 8, maxLength: 400 })),
  status: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('disabled')]))
}, { additionalProperties: false })
export type UpdateLlmBody = Static<typeof UpdateLlmBody>

/** The key itself has no representation here at all. */
export const LlmResponse = Type.Object({
  id: Type.String(),
  provider: ProviderEnum,
  label: Type.String(),
  model: Type.String(),
  credentialHint: Type.String(),
  status: Type.Union([Type.Literal('active'), Type.Literal('disabled')]),
  lastTestedAt: Type.Union([Type.String(), Type.Null()]),
  lastError: Type.Union([
    Type.Object({ message: Type.String(), at: Type.String() }),
    Type.Null()
  ]),
  /** How many projects would stop working if this were removed. */
  usedByProjects: Type.Integer(),
  createdAt: Type.String(),
  updatedAt: Type.String()
})

export const LlmListResponse = Type.Object({
  items: Type.Array(LlmResponse),
  total: Type.Integer()
})

export const LlmCatalogResponse = Type.Object({
  items: Type.Array(Type.Object({
    provider: ProviderEnum,
    label: Type.String(),
    defaultModel: Type.String(),
    suggestedModels: Type.Array(Type.String())
  }))
})

export const TestLlmResponse = Type.Object({
  ok: Type.Boolean(),
  message: Type.String()
})

export const DeleteLlmResponse = Type.Object({ deleted: Type.Boolean() })

export const LlmParams = Type.Object({ id: Type.String() })
export type LlmParams = Static<typeof LlmParams>
