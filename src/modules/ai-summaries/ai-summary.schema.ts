import { Static, Type } from '@sinclair/typebox'
import { LANGUAGES } from '../../shared/language'
import { REJECTION_REASONS } from './ai-summary.model'

export const SummaryResponse = Type.Object({
  id: Type.String(),
  headline: Type.String(),
  summary: Type.String(),
  severity: Type.Union([
    Type.Literal('positive'),
    Type.Literal('neutral'),
    Type.Literal('attention')
  ]),
  /** The measurements each claim rests on. */
  drivers: Type.Array(Type.Object({
    metricKey: Type.String(),
    from: Type.Union([Type.Number(), Type.Null()]),
    to: Type.Number(),
    note: Type.String()
  })),
  /**
   * The claims the check refused. Named rather than merely counted: a summary
   * of eight numbers above one piece of evidence says something went wrong
   * without saying which of the eight it was.
   */
  rejected: Type.Array(Type.Object({
    metricKey: Type.String(),
    from: Type.Union([Type.Number(), Type.Null()]),
    to: Type.Number(),
    reason: Type.Union(REJECTION_REASONS.map((reason) => Type.Literal(reason)))
  })),
  language: Type.Union(LANGUAGES.map((language) => Type.Literal(language))),
  provider: Type.String(),
  model: Type.String(),
  /** Which tools the model consulted, so the answer can be retraced. */
  toolCalls: Type.Array(Type.String()),
  /** False when a claim could not be matched to a stored measurement. */
  validated: Type.Boolean(),
  periodDays: Type.Integer(),
  generatedAt: Type.String()
})

export const LatestSummaryResponse = Type.Union([SummaryResponse, Type.Null()])

export const GenerateSummaryBody = Type.Object({
  periodDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 90, default: 7 }))
}, { additionalProperties: false })
export type GenerateSummaryBody = Static<typeof GenerateSummaryBody>
