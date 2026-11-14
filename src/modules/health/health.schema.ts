import { Static, Type } from '@sinclair/typebox'
import { HEALTH_STATUSES } from '../../shared/health'
import { METRIC_KEYS } from '../metrics/metric-catalog'

const StatusEnum = Type.Union(HEALTH_STATUSES.map((status) => Type.Literal(status)))
const MetricKeyEnum = Type.Union(METRIC_KEYS.map((key) => Type.Literal(key)))

/**
 * Everything about a rule except whether it is on.
 *
 * Written once so the one place the two directions differ is the one thing
 * that reads differently. Spelled out twice, the difference was a field in the
 * middle of six identical ones and nobody could see it.
 */
const RuleFields = Type.Object({
  signal: Type.String({ minLength: 2, maxLength: 60 }),
  metricKey: MetricKeyEnum,
  op: Type.Union([Type.Literal('>'), Type.Literal('<')]),
  atRisk: Type.Number(),
  critical: Type.Number()
})

/**
 * A rule as somebody writes it.
 *
 * `enabled` may be left out, and leaving it out means on — a rule nobody has
 * switched off is a rule that counts.
 */
export const HealthRuleSchema = Type.Composite(
  [RuleFields, Type.Object({ enabled: Type.Optional(Type.Boolean()) })],
  { additionalProperties: false }
)

/**
 * A rule as it is read back.
 *
 * `enabled` is always there. Sending it out the way it is stored would ask
 * every reader to know that absent means on, and an absent boolean is easy to
 * read as `false` — which would mark every rule behind the verdict as
 * switched off.
 */
export const StatedHealthRuleSchema = Type.Composite(
  [RuleFields, Type.Object({ enabled: Type.Boolean() })],
  { additionalProperties: false }
)

export const HealthSignalSchema = Type.Object({
  signal: Type.String(),
  severity: Type.Union([Type.Literal('at_risk'), Type.Literal('critical')]),
  metricKey: Type.String(),
  value: Type.Number(),
  threshold: Type.Number(),
  message: Type.String()
})

export const HealthResponse = Type.Object({
  status: StatusEnum,
  evaluatedAt: Type.Union([Type.String(), Type.Null()]),
  changedAt: Type.Union([Type.String(), Type.Null()]),
  /** True when the verdict rests on data that is no longer fresh. */
  stale: Type.Boolean(),
  signals: Type.Array(HealthSignalSchema),
  rules: Type.Array(StatedHealthRuleSchema)
})

export const HealthRulesBody = Type.Object({
  rules: Type.Array(HealthRuleSchema, { maxItems: 40 })
}, { additionalProperties: false })
export type HealthRulesBody = Static<typeof HealthRulesBody>

export const HealthRulesResponse = Type.Object({
  rules: Type.Array(StatedHealthRuleSchema)
})
