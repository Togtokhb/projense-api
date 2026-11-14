import { Static, Type } from '@sinclair/typebox'
import { RECIPIENT_STATUSES } from './recipient.model'

export const CreateRecipientBody = Type.Object({
  name: Type.String({ minLength: 2, maxLength: 120 }),
  email: Type.String({ format: 'email', maxLength: 200 }),
  /** Free text such as `CEO`; shown beside the name and nothing more. */
  title: Type.Optional(Type.String({ maxLength: 80 }))
}, { additionalProperties: false })
export type CreateRecipientBody = Static<typeof CreateRecipientBody>

export const UpdateRecipientBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 2, maxLength: 120 })),
  title: Type.Optional(Type.String({ maxLength: 80 }))
}, { additionalProperties: false })
export type UpdateRecipientBody = Static<typeof UpdateRecipientBody>

/** Tokens are absent by design: they are what the public links are made of. */
export const RecipientResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  email: Type.String(),
  title: Type.Union([Type.String(), Type.Null()]),
  status: Type.Union(RECIPIENT_STATUSES.map((status) => Type.Literal(status))),
  verifiedAt: Type.Union([Type.String(), Type.Null()]),
  unsubscribedAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String()
})

export const RecipientListResponse = Type.Object({
  items: Type.Array(RecipientResponse),
  /** Everything on the list, not the size of this page. */
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

export const ListRecipientsQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 }))
}, { additionalProperties: false })
export type ListRecipientsQuery = Static<typeof ListRecipientsQuery>

export const ResendVerificationResponse = Type.Object({
  sent: Type.Boolean(),
  message: Type.String()
})

export const PublicLinkResponse = Type.Object({
  ok: Type.Boolean(),
  message: Type.String()
})

export const RecipientParams = Type.Object({ id: Type.String() })
export type RecipientParams = Static<typeof RecipientParams>

export const TokenParams = Type.Object({ token: Type.String({ minLength: 20, maxLength: 200 }) })
export type TokenParams = Static<typeof TokenParams>
