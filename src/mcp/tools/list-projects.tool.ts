import { z } from 'zod'
import { Types } from 'mongoose'
import { FastifyInstance } from 'fastify'

export interface OrganizationToolContext {
  orgId: Types.ObjectId;
  models: FastifyInstance['models'];
}

/** Where a client starts: the ids every other tool asks for. */
const tool = {
  name: 'list_projects',
  title: 'Projects',
  description:
    'Every project in the organization with its id, its state in the plan, health verdict, ' +
    'target date and ' +
    'the systems it is connected to. Call this first: every other tool takes a projectId from here.',
  inputShape: {
    includeArchived: z.boolean().default(false)
      .describe('Include projects that are no longer tracked')
  },

  async run ({ orgId, models }: OrganizationToolContext, args: Record<string, unknown>) {
    const filter = args.includeArchived === true ? { orgId } : { orgId, archived: false }

    const [projects, integrations] = await Promise.all([
      models.Project.find(filter).sort({ name: 1 }),
      models.Integration.find({ orgId }).select('projectId provider')
    ])

    return projects.map((project) => ({
      projectId: project._id.toHexString(),
      name: project.name,
      // See `get_project_overview`: the same field, renamed for the same reason.
      state: project.status,
      archived: project.archived,
      health: project.health,
      targetDate: project.targetDate?.toISOString().slice(0, 10) ?? null,
      connectedTo: integrations
        .filter((integration) => integration.projectId.equals(project._id))
        .map((integration) => integration.provider)
    }))
  }
}

export default tool
