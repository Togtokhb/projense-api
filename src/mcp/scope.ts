import { Model, Types } from 'mongoose'
import { Provider } from '../providers/registry'
import { Integration } from '../modules/integrations/integration.model'

/**
 * What a server instance is allowed to see.
 *
 * The scope is fixed when the server is built, and tools take no organization
 * or project argument. An agent therefore cannot ask for another tenant's data:
 * there is no parameter through which to ask.
 */
export interface McpScope {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  projectName: string;
  /**
   * The project's connections, each adding its provider's own tools bound to
   * that connection alone. Closed ones included: their tools read what was
   * stored, and the overview says how old it is.
   */
  integrations: {
    provider: Provider;
    integrationId: Types.ObjectId;
    lastSuccessfulSyncAt?: Date;
  }[];
}

/** A project's scope, with the connections it has today. */
export async function resolveMcpScope (
  integrations: Model<Integration>,
  project: { orgId: Types.ObjectId; _id: Types.ObjectId; name: string }
): Promise<McpScope> {
  const found = await integrations
    .find({ orgId: project.orgId, projectId: project._id })
    .select('provider lastSuccessfulSyncAt')

  return {
    orgId: project.orgId,
    projectId: project._id,
    projectName: project.name,
    integrations: found.map((integration) => ({
      provider: integration.provider,
      integrationId: integration._id,
      lastSuccessfulSyncAt: integration.lastSuccessfulSyncAt
    }))
  }
}
