import { Static, Type } from '@sinclair/typebox'
import { METRIC_KEYS } from './metric-catalog'

const MetricKeyEnum = Type.Union(METRIC_KEYS.map((key) => Type.Literal(key)))

export const MetricPoint = Type.Object({
  metricKey: MetricKeyEnum,
  kind: Type.Union([Type.Literal('level'), Type.Literal('flow')]),
  unit: Type.Union([Type.Literal('count'), Type.Literal('ratio'), Type.Literal('hours')]),
  value: Type.Number(),
  sampleSize: Type.Union([Type.Integer(), Type.Null()]),
  periodStart: Type.String(),
  periodEnd: Type.String(),
  computedAt: Type.String()
})

export const LatestMetricsResponse = Type.Object({
  items: Type.Array(MetricPoint),
  /** Absent when nothing has been measured yet. */
  asOf: Type.Union([Type.String(), Type.Null()])
})

export const MetricSeriesQuery = Type.Object({
  keys: Type.Optional(Type.String({ description: 'Comma-separated metric keys' })),
  from: Type.Optional(Type.String({ format: 'date-time' })),
  to: Type.Optional(Type.String({ format: 'date-time' })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000, default: 200 }))
}, { additionalProperties: false })
export type MetricSeriesQuery = Static<typeof MetricSeriesQuery>

export const MetricSeriesResponse = Type.Object({
  items: Type.Array(MetricPoint),
  /** Everything the filter matches. More than `items` means the series was cut. */
  total: Type.Integer(),
  limit: Type.Integer()
})

export const RecomputeResponse = Type.Object({
  metricsWritten: Type.Integer(),
  periodStart: Type.String()
})
