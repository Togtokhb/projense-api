import { Static, Type } from '@sinclair/typebox'

const ActorKindEnum = Type.Union([
  Type.Literal('user'),
  Type.Literal('recipient'),
  Type.Literal('anonymous')
])

/**
 * One thing a person did.
 *
 * Deliberately not the stored entry. `change` is left out: it holds whatever a
 * route handed over, and a reply that promised to serialise it would be
 * promising a shape nothing checks. The list answers "who did what, to which
 * record, and did it work" — enough to find the entry worth looking at, and the
 * reading of one is a question for when somebody asks it.
 */
export const AuditLogItem = Type.Object({
  id: Type.String(),
  at: Type.String(),
  actor: Type.Object({
    kind: ActorKindEnum,
    /** Absent for a failed sign-in: nobody proved who they were. */
    userId: Type.Union([Type.String(), Type.Null()]),
    email: Type.Union([Type.String(), Type.Null()]),
    role: Type.Union([Type.String(), Type.Null()])
  }),
  action: Type.String(),
  resource: Type.Object({
    type: Type.String(),
    id: Type.Union([Type.String(), Type.Null()]),
    /** Copied when the entry was written, so a removed record still reads. */
    name: Type.Union([Type.String(), Type.Null()])
  }),
  /** What came back. A refusal is an entry worth having, not a missing one. */
  statusCode: Type.Integer(),
  ip: Type.Union([Type.String(), Type.Null()])
})

/**
 * One entry, with what actually moved.
 *
 * `before` and `after` cannot be described: one entry holds a user and the
 * next holds a list of thresholds. Declared as unknown so the serialiser passes
 * them through rather than stripping what it was not told about.
 */
export const AuditLogDetail = Type.Composite([
  AuditLogItem,
  Type.Object({
    /** The names of the fields that moved, alongside their values. */
    changedFields: Type.Array(Type.String()),
    change: Type.Union([
      Type.Object({
        before: Type.Unknown(),
        after: Type.Unknown()
      }),
      Type.Null()
    ])
  })
])

export const AuditLogParams = Type.Object({ id: Type.String() })

export const AuditListResponse = Type.Object({
  items: Type.Array(AuditLogItem),
  /** Everything the filter matches, not the size of this page. */
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

export const AuditListQuery = Type.Object({
  /** One person's trail. */
  actorId: Type.Optional(Type.String()),
  action: Type.Optional(Type.String()),
  /** Everything that happened to one record, whatever kind it is. */
  resourceId: Type.Optional(Type.String()),
  from: Type.Optional(Type.String({ format: 'date-time' })),
  to: Type.Optional(Type.String({ format: 'date-time' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  // The log only grows, so the oldest entries are out of reach without this
  // the moment there are more than one page of them.
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 }))
}, { additionalProperties: false })
export type AuditListQuery = Static<typeof AuditListQuery>
