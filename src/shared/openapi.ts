import { Static, Type } from '@sinclair/typebox'
import { LANGUAGES } from './language'

/**
 * The groups the reference is organised into.
 *
 * One per directory under `routes/`, so the reference is arranged the way the
 * code is. A route in a new directory needs a group added here, which is the
 * point: a test fails until every route has one.
 */
export const TAGS = [
  { name: 'Auth', description: 'Registration, sign-in, and who the caller is' },
  { name: 'Users', description: 'The people in an organization, and their invitations' },
  { name: 'Projects', description: 'The projects an organization is tracking' },
  { name: 'Metrics', description: 'What was measured, and its history' },
  { name: 'Health', description: 'The verdict on a project, and the rules behind it' },
  { name: 'Insights', description: 'Findings worth telling somebody about' },
  { name: 'AI', description: 'Summaries written from measurements' },
  { name: 'Integrations', description: 'Connections to the systems work is tracked in' },
  { name: 'Models', description: 'The model providers an organization has connected' },
  { name: 'MCP tokens', description: 'Credentials a person gives an MCP client such as Claude' },
  { name: 'Alerts', description: 'What is sent, and what was sent' },
  { name: 'Recipients', description: 'The people who receive reports without an account' },
  { name: 'Audit', description: 'What people did, kept as it was written' },
  { name: 'Service', description: 'Liveness' }
] as const

/**
 * What an error looks like, in the shape `@fastify/sensible` produces.
 *
 * Documented once and referenced, rather than repeated on every route: the
 * shape is the same everywhere, and a caller needs to read it once.
 */
export const ErrorResponse = Type.Object({
  statusCode: Type.Integer(),
  error: Type.String(),
  message: Type.String()
}, {
  $id: 'ErrorResponse',
  description: 'Something the request asked for could not be done'
})

/**
 * The `:id` in a project route.
 *
 * Shared so the three route files under `projects/` describe it the same way;
 * the value is checked as an ObjectId by the service, which reports anything
 * else as not found rather than as a bad request.
 */
export const ProjectParams = Type.Object({
  id: Type.String({ description: 'The project id' })
})

/**
 * Marks a route as reachable without a token.
 *
 * The document declares `bearerAuth` for everything, so this is the exception
 * rather than the rule: a route added later is documented as protected until
 * somebody says otherwise, which is the safer way round to be wrong.
 */
export const PUBLIC: { security: readonly Record<string, readonly string[]>[] } = {
  security: []
}

/**
 * Which language the caller reads in.
 *
 * Sentences are written in every language when the record is made and chosen
 * here, so the interface asks for the one it draws in. It is not the project's
 * `reportLanguage`: that is the language its reports go out in, which is a
 * different question and belongs to the project rather than to the reader.
 */
export const LanguageQuery = Type.Object({
  language: Type.Optional(Type.Union(LANGUAGES.map((language) => Type.Literal(language)), { default: 'mn' }))
}, { additionalProperties: false })
export type LanguageQuery = Static<typeof LanguageQuery>
