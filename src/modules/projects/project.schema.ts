import { Static, TSchema, Type } from '@sinclair/typebox'
import { PROJECT_HEALTHS, PROJECT_STATUSES } from './project.model'
import { LANGUAGES } from '../../shared/language'

const StatusEnum = Type.Union(PROJECT_STATUSES.map((status) => Type.Literal(status)))
const HealthEnum = Type.Union(PROJECT_HEALTHS.map((health) => Type.Literal(health)))

/**
 * A field that may be sent, left out, or sent as null to empty it.
 *
 * Validation coerces an incoming `null` to an empty string before the body
 * reaches a service, so the two arrive as one and are read as one. Saying
 * `null` here is what stops the value being rejected outright.
 */
const Nullable = <T extends TSchema>(schema: T) =>
  Type.Optional(Type.Union([schema, Type.Null()]))

/**
 * `health` and `progress` are deliberately absent from the writable shapes:
 * they are derived by the intelligence engine, and letting a client set them
 * would make the reported health untrustworthy.
 */
export const CreateProjectBody = Type.Object({
  name: Type.String({ minLength: 2, maxLength: 160 }),
  // Every field the response can answer with `null` accepts `null` on the way
  // in, because a screen reads a project, puts it in a form and writes it
  // back: whatever comes out has to be allowed back in. A field left out is
  // left alone; a field sent as null is being emptied.
  description: Nullable(Type.String({ maxLength: 2000 })),
  status: Type.Optional(StatusEnum),
  startDate: Nullable(Type.String({ format: 'date-time' })),
  targetDate: Nullable(Type.String({ format: 'date-time' })),
  managerId: Nullable(Type.String()),
  reportLanguage: Type.Optional(Type.Union(LANGUAGES.map((language) => Type.Literal(language)))),
  llmId: Nullable(Type.String())
}, { additionalProperties: false })
export type CreateProjectBody = Static<typeof CreateProjectBody>

export const UpdateProjectBody = Type.Partial(CreateProjectBody, { additionalProperties: false })
export type UpdateProjectBody = Static<typeof UpdateProjectBody>

export const ProjectResponse = Type.Object({
  id: Type.String(),
  name: Type.String(),
  description: Type.Union([Type.String(), Type.Null()]),
  status: StatusEnum,
  health: HealthEnum,
  progress: Type.Number(),
  /** Null where nothing dates the work, rather than a zero nobody computed. */
  expectedProgress: Type.Union([Type.Number(), Type.Null()]),
  startDate: Type.Union([Type.String(), Type.Null()]),
  targetDate: Type.Union([Type.String(), Type.Null()]),
  managerId: Type.Union([Type.String(), Type.Null()]),
  reportLanguage: Type.Union(LANGUAGES.map((language) => Type.Literal(language))),
  llmId: Type.Union([Type.String(), Type.Null()]),
  /** Put away, without losing what the work was doing at the time. */
  archived: Type.Boolean(),
  archivedAt: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  updatedAt: Type.String()
})
export type ProjectResponse = Static<typeof ProjectResponse>

export const ProjectListResponse = Type.Object({
  items: Type.Array(ProjectResponse),
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

export const ListProjectsQuery = Type.Object({
  status: Type.Optional(StatusEnum),
  /**
   * Archived projects are left out unless they are asked for.
   *
   * Archiving means "take this out of my way", so a list that kept showing them
   * would be refusing the only thing the action does.
   */
  archived: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 }))
}, { additionalProperties: false })
export type ListProjectsQuery = Static<typeof ListProjectsQuery>

/** Nothing of the project is left to answer with, so it says only that it went. */
export const DeleteProjectResponse = Type.Object({ deleted: Type.Boolean() })

export const ProjectParams = Type.Object({
  id: Type.String()
})
export type ProjectParams = Static<typeof ProjectParams>
