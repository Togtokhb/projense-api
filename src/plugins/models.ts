import fp from 'fastify-plugin'
import { Model } from 'mongoose'
import {
  OrganizationInvitation,
  organizationInvitationModel
} from '../modules/organizations/organization-invitation.model'
import { Organization, organizationModel } from '../modules/organizations/organization.model'
import { Integration, integrationModel } from '../modules/integrations/integration.model'
import { RawEvent, rawEventModel } from '../modules/integrations/sync/raw-event.model'
import { SyncRun, syncRunModel } from '../modules/integrations/sync/sync-run.model'
import { AiSummary, aiSummaryModel } from '../modules/ai-summaries/ai-summary.model'
import { HealthEvaluation, healthEvaluationModel } from '../modules/health/health.model'
import { Insight, insightModel } from '../modules/insights/insight.model'
import { Llm, llmConnectionModel } from '../modules/llms/llm.model'
import { AlertDelivery, alertDeliveryModel } from '../modules/alerts/delivery.model'
import { Recipient, recipientModel } from '../modules/recipients/recipient.model'
import { AlertRule, alertRuleModel } from '../modules/alerts/rule.model'
import { MetricSnapshot, metricSnapshotModel } from '../modules/metrics/metric.model'
import { Project, projectModel } from '../modules/projects/project.model'
import { AuditLog, auditLogModel } from '../modules/audit/audit.model'
import { AuthToken, authTokenModel } from '../modules/users/auth-token.model'
import { McpToken, mcpTokenModel } from '../modules/mcp-tokens/mcp-token.model'
import { Task, taskModel } from '../modules/tasks/task.model'
import { User, userModel } from '../modules/users/user.model'

/**
 * Registers every Mongoose model once per connection and exposes them as
 * `fastify.models`. Models are bound to the connection created by the mongo
 * plugin rather than the global Mongoose instance, so each app instance — including
 * the ones built in tests — stays independent.
 */
export default fp(async (fastify) => {
  fastify.decorate('models', {
    Organization: organizationModel(fastify.mongo),
    User: userModel(fastify.mongo),
    Project: projectModel(fastify.mongo),
    Integration: integrationModel(fastify.mongo),
    SyncRun: syncRunModel(fastify.mongo),
    Task: taskModel(fastify.mongo),
    RawEvent: rawEventModel(fastify.mongo),
    MetricSnapshot: metricSnapshotModel(fastify.mongo),
    HealthEvaluation: healthEvaluationModel(fastify.mongo),
    Insight: insightModel(fastify.mongo),
    AiSummary: aiSummaryModel(fastify.mongo),
    Llm: llmConnectionModel(fastify.mongo),
    AlertRule: alertRuleModel(fastify.mongo),
    AlertDelivery: alertDeliveryModel(fastify.mongo),
    Recipient: recipientModel(fastify.mongo),
    AuthToken: authTokenModel(fastify.mongo),
    McpToken: mcpTokenModel(fastify.mongo),
    AuditLog: auditLogModel(fastify.mongo),
    OrganizationInvitation: organizationInvitationModel(fastify.mongo)
  })

  // Unique indexes are part of the correctness of the auth flow, so make sure
  // they exist before the application starts serving requests.
  await Promise.all([
    fastify.models.Organization.createIndexes(),
    fastify.models.User.createIndexes(),
    fastify.models.Project.createIndexes(),
    fastify.models.Integration.createIndexes(),
    fastify.models.SyncRun.createIndexes(),
    fastify.models.Task.createIndexes(),
    fastify.models.RawEvent.createIndexes(),
    fastify.models.MetricSnapshot.createIndexes(),
    fastify.models.HealthEvaluation.createIndexes(),
    fastify.models.Insight.createIndexes(),
    fastify.models.AiSummary.createIndexes(),
    fastify.models.Llm.createIndexes(),
    fastify.models.AlertRule.createIndexes(),
    fastify.models.AlertDelivery.createIndexes(),
    fastify.models.Recipient.createIndexes(),
    fastify.models.AuthToken.createIndexes(),
    fastify.models.McpToken.createIndexes(),
    fastify.models.AuditLog.createIndexes(),
    fastify.models.OrganizationInvitation.createIndexes()
  ])
}, { name: 'models', dependencies: ['mongo'] })

export interface Models {
  Organization: Model<Organization>;
  User: Model<User>;
  Project: Model<Project>;
  Integration: Model<Integration>;
  SyncRun: Model<SyncRun>;
  Task: Model<Task>;
  RawEvent: Model<RawEvent>;
  MetricSnapshot: Model<MetricSnapshot>;
  HealthEvaluation: Model<HealthEvaluation>;
  Insight: Model<Insight>;
  AiSummary: Model<AiSummary>;
  Llm: Model<Llm>;
  AlertRule: Model<AlertRule>;
  AlertDelivery: Model<AlertDelivery>;
  Recipient: Model<Recipient>;
  AuthToken: Model<AuthToken>;
  McpToken: Model<McpToken>;
  AuditLog: Model<AuditLog>;
  OrganizationInvitation: Model<OrganizationInvitation>;
}

declare module 'fastify' {
  export interface FastifyInstance {
    models: Models;
  }
}
