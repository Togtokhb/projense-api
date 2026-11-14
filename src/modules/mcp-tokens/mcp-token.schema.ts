import { Static, Type } from '@sinclair/typebox'

export const MCP_TOKEN_LIFETIMES = [30, 90, 365] as const

export const CreateMcpTokenBody = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 100 }),
  /** Omitted means 90. */
  expiresInDays: Type.Optional(Type.Union(MCP_TOKEN_LIFETIMES.map((days) => Type.Literal(days))))
}, { additionalProperties: false })
export type CreateMcpTokenBody = Static<typeof CreateMcpTokenBody>

/** The token itself has no representation here at all. */
export const McpTokenResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  tokenHint: Type.String(),
  expiresAt: Type.String(),
  lastUsedAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String()
})

/** The only response that carries the token, and the only time it is shown. */
export const CreatedMcpTokenResponse = Type.Composite([
  McpTokenResponse,
  Type.Object({ token: Type.String() })
])

export const McpTokenListResponse = Type.Object({
  items: Type.Array(McpTokenResponse),
  total: Type.Integer()
})

export const DeleteMcpTokenResponse = Type.Object({ deleted: Type.Boolean() })

export const McpTokenParams = Type.Object({ id: Type.String() })
export type McpTokenParams = Static<typeof McpTokenParams>
