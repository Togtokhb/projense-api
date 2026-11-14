import { Static, Type } from '@sinclair/typebox'

/**
 * What was sent, as it is read back.
 *
 * Beside the rules rather than inside them: a rule says when somebody should be
 * told something and can be edited at any time, while a delivery is a record of
 * something that already happened and is never touched again. They are read
 * together — a rule that reaches nobody looks like a working rule until you
 * look here — but they are not the same kind of thing.
 */
export const DeliveryResponse = Type.Object({
  id: Type.String(),
  /**
   * The project this was about.
   *
   * Every trigger there is names one, so today this is always present. It is
   * nullable because the stored shape allows an alert about nothing in
   * particular, and a reader that assumes otherwise would be assuming more
   * than the record promises.
   */
  projectId: Type.Union([Type.String(), Type.Null()]),
  /** The rule that decided this was worth sending. */
  ruleId: Type.String(),
  subject: Type.String(),
  periodKey: Type.String(),
  channel: Type.String(),
  recipients: Type.Array(Type.String()),
  title: Type.String(),
  status: Type.Union([Type.Literal('sent'), Type.Literal('failed'), Type.Literal('skipped')]),
  attempts: Type.Integer(),
  lastError: Type.Union([Type.String(), Type.Null()]),
  /** Why nothing was sent although nothing broke. */
  warning: Type.Union([Type.String(), Type.Null()]),
  sentAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String()
})

export const DeliveryListResponse = Type.Object({
  items: Type.Array(DeliveryResponse),
  /** Everything the filter matches, not the size of this page. */
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

export const ListDeliveriesQuery = Type.Object({
  projectId: Type.Optional(Type.String()),
  ruleId: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 }))
}, { additionalProperties: false })
export type ListDeliveriesQuery = Static<typeof ListDeliveriesQuery>
