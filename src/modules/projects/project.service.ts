import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { Project } from './project.model'
import { CreateProjectBody, ListProjectsQuery, ProjectResponse, UpdateProjectBody } from './project.schema'

/**
 * Every function here takes the caller's organization and filters by it. A
 * project belonging to another tenant is reported as missing rather than
 * forbidden, so the API never confirms that an unknown id exists.
 */

function toResponse (project: Project): ProjectResponse {
  return {
    id: project._id.toHexString(),
    name: project.name,
    description: project.description ?? null,
    status: project.status,
    archived: project.archived ?? false,
    archivedAt: project.archivedAt?.toISOString() ?? null,
    health: project.health,
    progress: project.progress,
    expectedProgress: project.expectedProgress ?? null,
    startDate: project.startDate?.toISOString() ?? null,
    targetDate: project.targetDate?.toISOString() ?? null,
    managerId: project.managerId?.toHexString() ?? null,
    reportLanguage: project.reportLanguage ?? 'mn',
    llmId: project.llmId?.toHexString() ?? null,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString()
  }
}

function notFound (fastify: FastifyInstance) {
  return fastify.httpErrors.notFound('Project not found')
}

/** Rejects ids that are not ObjectIds before they reach the database. */
function toObjectId (fastify: FastifyInstance, id: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) throw notFound(fastify)
  return new Types.ObjectId(id)
}

/**
 * Confirms a model connection belongs to the caller's organization.
 *
 * Without this check a project could be pointed at another tenant's connection,
 * and its summaries would be written on somebody else's account.
 */
async function assertLlmInOrg (fastify: FastifyInstance, orgId: string, llmId?: string | null) {
  if (!llmId) return

  if (!Types.ObjectId.isValid(llmId)) {
    throw fastify.httpErrors.badRequest('Unknown model connection')
  }

  const exists = await fastify.models.Llm.exists({ _id: llmId, orgId })
  if (!exists) throw fastify.httpErrors.badRequest('Unknown model connection')
}

/** Confirms that a manager, when given, belongs to the caller's organization. */
async function assertManagerInOrg (fastify: FastifyInstance, orgId: string, managerId?: string) {
  if (!managerId) return

  if (!Types.ObjectId.isValid(managerId)) {
    throw fastify.httpErrors.badRequest('Unknown manager')
  }

  const exists = await fastify.models.User.exists({ _id: managerId, orgId, status: 'active' })
  if (!exists) throw fastify.httpErrors.badRequest('Unknown manager')
}

export async function listProjects (fastify: FastifyInstance, orgId: string, query: ListProjectsQuery) {
  const limit = query.limit ?? 20
  const offset = query.offset ?? 0
  // Archived projects are left out unless asked for. `$ne: true` rather than
  // `false`, because a project stored before the flag existed has no field.
  const filter = {
    orgId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.archived ? { archived: true } : { archived: { $ne: true } })
  }

  const [items, total] = await Promise.all([
    fastify.models.Project.find(filter).sort({ updatedAt: -1 }).skip(offset).limit(limit),
    fastify.models.Project.countDocuments(filter)
  ])

  return { items: items.map(toResponse), total, limit, offset }
}

export async function getProject (fastify: FastifyInstance, orgId: string, id: string) {
  const project = await fastify.models.Project.findOne({ _id: toObjectId(fastify, id), orgId })
  if (!project) throw notFound(fastify)

  return toResponse(project)
}

/** The fields a caller can empty by sending nothing in them. */
const CLEARABLE: readonly string[] = [
  'description', 'startDate', 'targetDate', 'managerId', 'llmId'
]

/**
 * Splits a body into the values to write and the fields to empty.
 *
 * A field that is absent was not mentioned, and is left as it is. A field sent
 * as null is being emptied — and arrives as an empty string, because
 * validation coerces null before the body gets here, so the two are the same
 * request and are read as one.
 *
 * An emptied field is removed rather than stored blank. An empty string does
 * not cast where an id or a date belongs, and the failure surfaces as a 500
 * from the driver rather than as anything a caller can act on.
 */
function splitBody (body: Record<string, unknown>) {
  const set: Record<string, unknown> = {}
  const cleared: string[] = []

  for (const [key, value] of Object.entries(body)) {
    if (value === undefined) continue

    if ((value === null || value === '') && CLEARABLE.includes(key)) {
      cleared.push(key)
      continue
    }

    set[key] = value
  }

  if (typeof set.startDate === 'string') set.startDate = new Date(set.startDate)
  if (typeof set.targetDate === 'string') set.targetDate = new Date(set.targetDate)

  return { set, cleared }
}

export async function createProject (fastify: FastifyInstance, orgId: string, body: CreateProjectBody) {
  // Checked against what will actually be written, so a reference being
  // cleared is never looked up.
  const { set } = splitBody(body)
  await assertManagerInOrg(fastify, orgId, set.managerId as string | undefined)
  await assertLlmInOrg(fastify, orgId, set.llmId as string | undefined)

  const project = await fastify.models.Project.create({ ...set, orgId })

  return toResponse(project)
}

export async function updateProject (fastify: FastifyInstance, orgId: string, id: string, body: UpdateProjectBody) {
  const { set, cleared } = splitBody(body)
  await assertManagerInOrg(fastify, orgId, set.managerId as string | undefined)
  await assertLlmInOrg(fastify, orgId, set.llmId as string | undefined)

  const update: Record<string, unknown> = {}
  if (Object.keys(set).length > 0) update.$set = set
  // Written as `$unset` rather than as a blank value, so a project without a
  // manager is a project with no manager field, not one pointing at nothing.
  if (cleared.length > 0) {
    update.$unset = Object.fromEntries(cleared.map((field) => [field, '']))
  }

  const project = await fastify.models.Project.findOneAndUpdate(
    { _id: toObjectId(fastify, id), orgId },
    update,
    {
      returnDocument: 'after',
      runValidators: true
    }
  )
  if (!project) throw notFound(fastify)

  return toResponse(project)
}

/**
 * Takes a project out of the way, keeping everything it collected.
 *
 * A flag rather than a status, because the two answer different questions. A
 * status says how the work is going; archiving says whether anybody still wants
 * to see it. Stored as a status, archiving a project in flight would overwrite
 * `active` with nothing to put back — and putting it back is the whole point of
 * being able to undo this.
 *
 * Deleting instead would discard metric snapshots that cannot be rebuilt: the
 * source system answers for today, never for last month.
 */
export async function archiveProject (fastify: FastifyInstance, orgId: string, id: string) {
  const project = await fastify.models.Project.findOneAndUpdate(
    { _id: toObjectId(fastify, id), orgId },
    { archived: true, archivedAt: new Date() },
    { returnDocument: 'after' }
  )
  if (!project) throw notFound(fastify)

  return toResponse(project)
}

/**
 * What a project has collected, and what it would cost to lose.
 *
 * Named so a refusal can say what is in the way. "This project has data" leaves
 * somebody to guess; "238 measurements" tells them what they are about to be
 * glad they did not throw away.
 *
 * The order is the order a reader cares about: the measurements first, because
 * they are the ones no source system can give back.
 */
const COLLECTED: Array<{ model: keyof FastifyInstance['models']; describe: (count: number) => string }> = [
  { model: 'MetricSnapshot', describe: (n) => `${n} measurement(s)` },
  { model: 'HealthEvaluation', describe: (n) => `${n} health verdict(s)` },
  { model: 'Insight', describe: (n) => `${n} finding(s)` },
  { model: 'AiSummary', describe: (n) => `${n} summary(ies)` },
  { model: 'SyncRun', describe: (n) => `${n} sync run(s)` },
  { model: 'RawEvent', describe: (n) => `${n} stored payload(s)` },
  { model: 'AlertDelivery', describe: (n) => `${n} sent message(s)` }
]

/**
 * Removes a project that never collected anything.
 *
 * The limit is what makes this safe to offer at all. Metric snapshots, verdicts
 * and findings are written once a day and cannot be rebuilt — a source system
 * answers for today and never for last month — so a project with history can
 * only be archived. What is left is the case this exists for: one created by
 * mistake, which has nothing behind it and no reason to sit in a list forever.
 *
 * A manager may do it for the same reason: with nothing collected there is
 * nothing to lose, and the irreversible part of the action has no subject.
 *
 * Two things go with it, and both are configuration rather than history: the
 * integration connection, which holds encrypted credentials that must not
 * outlive what they were for, and any alert rule aimed at this project alone.
 * A rule covering every project is left where it is.
 */
export async function deleteProject (fastify: FastifyInstance, orgId: string, id: string) {
  const projectId = toObjectId(fastify, id)
  const project = await fastify.models.Project.findOne({ _id: projectId, orgId })
  if (!project) throw notFound(fastify)

  const scope = { orgId: project.orgId, projectId }

  const counts = await Promise.all(
    COLLECTED.map(async ({ model, describe }) => {
      const count = await (fastify.models[model] as { countDocuments(filter: object): Promise<number> })
        .countDocuments(scope)
      return count > 0 ? describe(count) : null
    })
  )

  // A provider's records are its own; it says what it holds for the project.
  // Every registered provider is asked, not only the connected one: records
  // outlive the connection that collected them.
  const collected = await Promise.all(
    Object.values(fastify.providers).map((runtime) => runtime.countCollected(scope))
  )

  const holding = [...counts.filter(Boolean), ...collected.flat()]
  if (holding.length > 0) {
    throw fastify.httpErrors.conflict(
      `This project has collected data and can only be archived: ${holding.join(', ')}`
    )
  }

  await Promise.all([
    // Credentials first: whatever else fails, they do not outlive the project.
    fastify.models.Integration.deleteMany(scope),
    fastify.models.AlertRule.deleteMany({ orgId: project.orgId, projectId })
  ])

  await fastify.models.Project.deleteOne({ _id: projectId, orgId })

  return { deleted: true }
}

/**
 * Puts it back.
 *
 * Nothing has to be restored: the status was never touched, so the project
 * returns saying exactly what it was saying when it was put away.
 */
export async function unarchiveProject (fastify: FastifyInstance, orgId: string, id: string) {
  const project = await fastify.models.Project.findOneAndUpdate(
    { _id: toObjectId(fastify, id), orgId },
    { archived: false, $unset: { archivedAt: '' } },
    { returnDocument: 'after' }
  )
  if (!project) throw notFound(fastify)

  return toResponse(project)
}
