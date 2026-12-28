import { Static, Type } from '@sinclair/typebox'
import { ROLES, USER_STATUSES } from './user.model'
import { LANGUAGES } from '../../shared/language'

const RoleEnum = Type.Union(ROLES.map((role) => Type.Literal(role)))
const LanguageEnum = Type.Union(LANGUAGES.map((language) => Type.Literal(language)))

export const InviteUserBody = Type.Object({
  name: Type.String({ minLength: 2, maxLength: 120 }),
  email: Type.String({ format: 'email', maxLength: 200 }),
  role: RoleEnum,
  language: Type.Optional(LanguageEnum)
}, { additionalProperties: false })
export type InviteUserBody = Static<typeof InviteUserBody>

export const UpdateUserBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 2, maxLength: 120 })),
  role: Type.Optional(RoleEnum),
  language: Type.Optional(LanguageEnum)
}, { additionalProperties: false })
export type UpdateUserBody = Static<typeof UpdateUserBody>

/**
 * What a caller sees of another user.
 *
 * The response schema is also the serialiser, so a field absent here cannot
 * reach a response however the service changes: neither the password hash nor
 * anything from `auth_tokens` has a way out.
 */
export const UserResponse = Type.Object({
  id: Type.String(),
  email: Type.String(),
  name: Type.String(),
  role: RoleEnum,
  status: Type.Union(USER_STATUSES.map((status) => Type.Literal(status))),
  language: LanguageEnum,
  lastLoginAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String()
})
export type UserResponse = Static<typeof UserResponse>

export const UserListResponse = Type.Object({
  items: Type.Array(UserResponse),
  /** Everyone in the organization, not the size of this page. */
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

/**
 * The default is the maximum on purpose.
 *
 * This list has two jobs: a table somebody pages through, and looking up the
 * name behind an id on screens that show one — a project's manager, a rule's
 * recipients. A low default would quietly break the second the day an
 * organization outgrew it, and the symptom would be a name turning into
 * "unassigned" rather than anything that looks like paging.
 *
 * So asking for nothing returns everyone up to a bound that a real
 * organization has to grow into deliberately, and a caller that wants pages
 * says so.
 */
export const ListUsersQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 200 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 }))
}, { additionalProperties: false })
export type ListUsersQuery = Static<typeof ListUsersQuery>

export const InvitationSentResponse = Type.Object({
  user: UserResponse,
  invitationSent: Type.Boolean()
})

/** What the page behind an invitation link may show before anyone signs in. */
export const InvitationResponse = Type.Object({
  name: Type.String(),
  email: Type.String(),
  role: Type.String(),
  organizationName: Type.String()
})

export const AcceptInvitationBody = Type.Object({
  password: Type.String({ minLength: 12, maxLength: 200 })
}, { additionalProperties: false })
export type AcceptInvitationBody = Static<typeof AcceptInvitationBody>

export const ForgotPasswordBody = Type.Object({
  email: Type.String({ format: 'email', maxLength: 200 })
}, { additionalProperties: false })
export type ForgotPasswordBody = Static<typeof ForgotPasswordBody>

/**
 * The same answer whether or not the address has an account.
 *
 * A different one would turn the endpoint into a way of asking which of ten
 * thousand work addresses belong to people here.
 */
export const ForgotPasswordResponse = Type.Object({
  message: Type.String()
})

export const ResetPasswordBody = Type.Object({
  password: Type.String({ minLength: 12, maxLength: 200 })
}, { additionalProperties: false })
export type ResetPasswordBody = Static<typeof ResetPasswordBody>

export const PasswordResetResponse = Type.Object({
  email: Type.String(),
  name: Type.String()
})

export const ChangePasswordBody = Type.Object({
  currentPassword: Type.String({ maxLength: 200 }),
  password: Type.String({ minLength: 12, maxLength: 200 })
}, { additionalProperties: false })
export type ChangePasswordBody = Static<typeof ChangePasswordBody>

export const UserParams = Type.Object({ id: Type.String() })
export type UserParams = Static<typeof UserParams>

/** The token in a link, whether it invites somebody or resets a password. */
export const LinkParams = Type.Object({
  token: Type.String({ minLength: 20, maxLength: 200 })
})
export type LinkParams = Static<typeof LinkParams>

export const InvitationParams = LinkParams
export type InvitationParams = LinkParams
