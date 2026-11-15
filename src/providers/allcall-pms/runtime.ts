import { Model } from 'mongoose'
import { ProviderRuntime, RuntimeDependencies } from '../types'
import { Task, taskModel } from '../../modules/tasks/task.model'
import { Client } from './records'
import { registerModels } from './models'
import { measure } from './metrics'
import { taskNotes } from './task-notes'
import { syncPlan } from './sync'
import { listPendingApprovalsTool } from './tools/list-pending-approvals.tool'
import { listStagesTool } from './tools/list-stages.tool'
import { listActionsTool } from './tools/list-actions.tool'

/** AllCall bound to a database: its records, and everything done with them. */
export function createRuntime ({ db, log }: RuntimeDependencies): ProviderRuntime<Client> {
  const models = registerModels(db)
  // The core's model on this connection, registered by whichever of the two
  // plugins gets there first. See `registerModels` for why it is reused.
  const tasks = (db.models.Task as Model<Task> | undefined) ?? taskModel(db)

  return {
    async ensureIndexes () {
      // The base's too: the kinds share a collection, and the identity index
      // that makes a sync idempotent is declared on the base.
      await Promise.all([
        models.Record.createIndexes(),
        models.Action.createIndexes(),
        models.Stage.createIndexes(),
        tasks.createIndexes()
      ])
    },

    sync (context) {
      const { orgId, projectId, integrationId } = context
      return syncPlan({ orgId, projectId, integrationId, models, tasks, log }, context)
    },

    measure: (input) => measure(models, tasks, input),

    annotateTasks: ({ orgId, projectId, integrationId }, taskIds) =>
      taskNotes(models, { orgId, projectId, integrationId }, taskIds),

    mcpTools: [
      listPendingApprovalsTool(models, tasks),
      listStagesTool(models, tasks),
      listActionsTool(models, tasks)
    ],

    /**
     * Everything stays, marked as no longer arriving — the same treatment a
     * record gets when the source stops returning it. The measurements already
     * leave marked records out, and the history behind past ones is kept.
     */
    async disconnect ({ orgId, integrationId }, at) {
      const scope = { orgId, integrationId, missingSince: { $exists: false } }
      const mark = { $set: { missingSince: at } }

      const [marked, actions, stages] = await Promise.all([
        tasks.updateMany(scope as never, mark),
        models.Action.updateMany(scope as never, mark),
        // The phases go too. Left carrying weight with no work behind them,
        // they would turn the weighted figure into a measured zero — "this
        // project has not started" — where it should simply stop being
        // reported.
        models.Stage.updateMany(scope as never, mark)
      ])

      return {
        tasks: marked.modifiedCount ?? 0,
        actions: actions.modifiedCount ?? 0,
        stages: stages.modifiedCount ?? 0
      }
    },

    async countCollected (scope) {
      const [counted, actions, stages] = await Promise.all([
        tasks.countDocuments(scope as never),
        models.Action.countDocuments(scope),
        models.Stage.countDocuments(scope)
      ])

      return [
        counted > 0 ? `${counted} task(s)` : null,
        actions > 0 ? `${actions} update(s)` : null,
        stages > 0 ? `${stages} phase(s)` : null
      ].filter((line): line is string => line !== null)
    }
  }
}
