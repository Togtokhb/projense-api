import { Static, Type } from '@sinclair/typebox'
import { ROLES } from '../users/user.model'
import { SEVERITIES, TRIGGERS } from './rule.model'
import { CHANNEL_NAMES } from '../mail'

const TriggerEnum = Type.Union(TRIGGERS.map((trigger) => Type.Literal(trigger)))
const RoleEnum = Type.Union(ROLES.map((role) => Type.Literal(role)))
const SeverityEnum = Type.Union(SEVERITIES.map((severity) => Type.Literal(severity)))

const Condition = Type.Object({
  minSeverity: Type.Optional(SeverityEnum),
  statuses: Type.Optional(Type.Array(Type.String(), { maxItems: 4 })),
  dayOfWeek: Type.Optional(Type.Integer({ minimum: 0, maximum: 6 })),
  hourLocal: Type.Optional(Type.Integer({ minimum: 0, maximum: 23 })),
  minuteLocal: Type.Optional(Type.Integer({ minimum: 0, maximum: 59 }))
}, { additionalProperties: false })

/**
 * Recipients are named by role or by user. There is no field for an address:
 * one would let a rule carry an organization's project data to anyone.
 */
const Recipients = Type.Object({
  roles: Type.Optional(Type.Array(RoleEnum, { maxItems: 4 })),
  userIds: Type.Optional(Type.Array(Type.String(), { maxItems: 50 })),
  /** Addresses already on the organization's list, each having confirmed. */
  recipientIds: Type.Optional(Type.Array(Type.String(), { maxItems: 50 }))
}, { additionalProperties: false })

export const CreateRuleBody = Type.Object({
  /** Absent means every project in the organization. */
  projectId: Type.Optional(Type.String()),
  trigger: TriggerEnum,
  condition: Type.Optional(Condition),
  channel: Type.Optional(Type.Union(CHANNEL_NAMES.map((name) => Type.Literal(name)))),
  recipients: Recipients,
  enabled: Type.Optional(Type.Boolean())
}, { additionalProperties: false })
export type CreateRuleBody = Static<typeof CreateRuleBody>

export const UpdateRuleBody = Type.Partial(CreateRuleBody, { additionalProperties: false })
export type UpdateRuleBody = Static<typeof UpdateRuleBody>

export const RuleResponse = Type.Object({
  id: Type.String(),
  projectId: Type.Union([Type.String(), Type.Null()]),
  trigger: TriggerEnum,
  condition: Condition,
  channel: Type.String(),
  recipients: Type.Object({
    roles: Type.Array(Type.String()),
    userIds: Type.Array(Type.String()),
    recipientIds: Type.Array(Type.String())
  }),
  /** How many people this rule currently reaches. */
  recipientCount: Type.Integer(),
  enabled: Type.Boolean(),
  createdAt: Type.String(),
  updatedAt: Type.String()
})

export const RuleListResponse = Type.Object({
  items: Type.Array(RuleResponse),
  total: Type.Integer()
})

export const RuleParams = Type.Object({ id: Type.String() })
export type RuleParams = Static<typeof RuleParams>
