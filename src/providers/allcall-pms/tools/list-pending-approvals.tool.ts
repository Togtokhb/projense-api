import { z } from 'zod'
import { ProviderTool } from '../../types'
import { Models } from '../models'
import { CoreTasks } from '../metrics/scope'

/**
 * Work that has been reported but not yet accepted.
 *
 * This is the detail behind the finding the source system cannot state itself:
 * tasks that look late when what is late is the decision about them.
 */
export function listPendingApprovalsTool (models: Models, tasks: CoreTasks): ProviderTool {
  return {
    name: 'list_pending_approvals',
    title: 'Updates awaiting a decision',
    description:
      'Reported updates that nobody has accepted or rejected yet: who reported them, on which ' +
      'task, how long they have waited, and what progress they claim.',
    inputShape: {
      limit: z.number().int().min(1).max(50).default(20)
    },
    promptHint: 'list_pending_approvals when updates are waiting, to say who is waiting on what.',
    // Who is waiting on what, which is the story the approval signals already
    // raise. It states no figure the summary would have to carry unchecked.
    forSummary: true,

    async run ({ scope }, args) {
      const actions = await models.Action
        .find({
          orgId: scope.orgId,
          projectId: scope.projectId,
          integrationId: scope.integrationId,
          reviewState: 'pending',
          missingSince: { $exists: false }
        })
        .sort({ 'source.createdAt': 1 })
        .limit((args.limit as number) ?? 20)

      const taskIds = [
        ...new Map(actions.map((action) => [
          action.taskId.toHexString(),
          action.taskId
        ])).values()
      ]

      // Scoped, although the ids came from a query that was scoped a moment ago.
      // This is a surface a language model reaches, and "safe because of the line
      // above" is a property that disappears the first time somebody moves one of
      // the two. The ids are passed as they are stored rather than as text: a
      // string works only while Mongoose is there to convert it, and reads that
      // skip it come back empty instead of failing.
      const items = await tasks.find({
        _id: { $in: taskIds },
        orgId: scope.orgId,
        projectId: scope.projectId,
        integrationId: scope.integrationId
      })

      const titles = new Map(items.map((item) => [
        item._id.toHexString(),
        { title: item.title, key: item.source.externalKey ?? null, dueDate: item.dueDate }
      ]))

      const now = Date.now()

      return {
        items: actions.map((action) => {
          const owner = titles.get(action.taskId.toHexString())
          const createdAt = action.source.createdAt

          return {
            task: owner?.title ?? null,
            taskKey: owner?.key ?? null,
            dueDate: owner?.dueDate?.toISOString().slice(0, 10) ?? null,
            reportedBy: action.author?.name ?? null,
            organization: action.author?.organization ?? null,
            comment: action.comment ?? null,
            claimsProgress: action.reportedProgress ?? null,
            reportedAt: createdAt?.toISOString() ?? null,
            waitingHours: createdAt ? Math.round((now - createdAt.getTime()) / 3_600_000) : null
          }
        })
      }
    }
  }
}
