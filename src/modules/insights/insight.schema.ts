import { Static, Type } from '@sinclair/typebox'
import { LanguageQuery } from '../../shared/openapi'
import { INSIGHT_SEVERITIES, INSIGHT_TYPES } from './insight.types'

const SeverityEnum = Type.Union(INSIGHT_SEVERITIES.map((severity) => Type.Literal(severity)))
const TypeEnum = Type.Union(INSIGHT_TYPES.map((type) => Type.Literal(type)))

export const InsightItem = Type.Object({
  id: Type.String(),
  type: TypeEnum,
  severity: SeverityEnum,
  title: Type.String(),
  body: Type.String(),
  suggestedAction: Type.Union([Type.String(), Type.Null()]),
  /** The measurements the finding rests on. */
  evidence: Type.Array(Type.Object({
    metricKey: Type.String(),
    from: Type.Union([Type.Number(), Type.Null()]),
    to: Type.Number(),
    change: Type.Union([Type.Number(), Type.Null()]),
    threshold: Type.Union([Type.Number(), Type.Null()])
  })),
  status: Type.Union([Type.Literal('open'), Type.Literal('resolved')]),
  detectedAt: Type.String(),
  lastSeenAt: Type.String(),
  resolvedAt: Type.Union([Type.String(), Type.Null()]),
  occurrences: Type.Integer()
})

export const InsightListResponse = Type.Object({
  items: Type.Array(InsightItem),
  /** Everything the filter matches, not the size of this page. */
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

export const InsightListQuery = Type.Object({
  status: Type.Optional(Type.Union([Type.Literal('open'), Type.Literal('resolved')])),
  severity: Type.Optional(SeverityEnum),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, default: 50 })),
  // Resolved findings are kept rather than deleted, so a project accumulates
  // them: without this there is no second page and the older ones are out of
  // reach the moment there are more than the limit.
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 })),
  // The findings are sentences; see `LanguageQuery`.
  ...LanguageQuery.properties
}, { additionalProperties: false })
export type InsightListQuery = Static<typeof InsightListQuery>

export const DetectInsightsResponse = Type.Object({
  opened: Type.Integer(),
  continued: Type.Integer(),
  resolved: Type.Integer()
})
