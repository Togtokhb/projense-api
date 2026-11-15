import { z } from 'zod'
import { ProviderTool } from '../../types'
import { Models } from '../models'
import { CoreTasks } from '../metrics/scope'
import { reportWeeks } from '../../../shared/time'

const HOUR_MS = 3_600_000

/**
 * What was recorded on the work during a week: the updates people reported,
 * what they said, and what was decided about them. The detail a weekly report
 * needs when no task was closed and the figures alone read as nothing done.
 */
export function listActionsTool (models: Models, tasks: CoreTasks): ProviderTool {
  return {
    name: 'list_actions',
    title: 'Updates and decisions by week',
    description:
      'What was recorded on tasks during a reporting week, Monday to Sunday — the previous week ' +
      'unless weekOf names another: progress updates and comments people reported, and the ' +
      'decisions accepting or rejecting them, with the reason given. These are entries in the ' +
      'task system, not action items. An entry is listed when it was reported in the week or ' +
      'decided in it; reportedInWeek and decidedInWeek say which. claimsProgress is what the ' +
      'reporter claims, and counts only once accepted.',
    inputShape: {
      weekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
        .describe('Any day of the reporting week, YYYY-MM-DD. Omitted means last week'),
      limit: z.number().int().min(1).max(100).default(50)
    },

    async run ({ scope, timeZone }, args) {
      const limit = (args.limit as number) ?? 50
      const now = new Date()
      const { reporting } = reportWeeks(now, timeZone, { weekOf: args.weekOf as string | undefined })
      const inWeek = { $gte: reporting.start, $lt: reporting.end }

      const filter = {
        orgId: scope.orgId,
        projectId: scope.projectId,
        integrationId: scope.integrationId,
        missingSince: { $exists: false },
        $or: [{ 'source.createdAt': inWeek }, { resolvedAt: inWeek }]
      }

      const [total, actions] = await Promise.all([
        models.Action.countDocuments(filter),
        models.Action.find(filter).sort({ 'source.createdAt': 1, _id: 1 }).limit(limit)
      ])

      const taskIds = [
        ...new Map(actions.map((action) => [action.taskId.toHexString(), action.taskId])).values()
      ]

      // Scoped again rather than trusted from the query above: this is a
      // surface a language model reaches.
      const items = await tasks.find({
        _id: { $in: taskIds },
        orgId: scope.orgId,
        projectId: scope.projectId,
        integrationId: scope.integrationId
      })

      const owners = new Map(items.map((item) => [item._id.toHexString(), item]))
      const within = (date?: Date) => date !== undefined && date >= reporting.start && date < reporting.end

      return {
        period: { from: reporting.firstDay, to: reporting.lastDay },
        total,
        truncated: total > limit,
        items: actions.map((action) => {
          const owner = owners.get(action.taskId.toHexString())
          const reportedAt = action.source.createdAt
          const decidedAt = action.resolvedAt
          // A report still waiting is measured to now; a plain comment waits
          // on nobody.
          const waitedUntil = decidedAt ?? (action.reviewState === 'pending' ? now : undefined)

          return {
            task: owner?.title ?? null,
            taskKey: owner?.source.externalKey ?? null,
            taskStatus: owner?.status ?? null,
            type: action.type,
            reportedBy: action.author?.name ?? null,
            organization: action.author?.organization ?? null,
            comment: action.comment ?? null,
            claimsProgress: action.reportedProgress ?? null,
            attachments: action.attachments.map((file) => file.name),
            reportedAt: reportedAt?.toISOString() ?? null,
            reportedInWeek: within(reportedAt),
            state: action.reviewState,
            decidedAt: decidedAt?.toISOString() ?? null,
            decidedInWeek: within(decidedAt),
            decidedBy: action.reviewer?.name ?? null,
            decisionComment: action.reviewComment ?? null,
            waitedHours: reportedAt && waitedUntil
              ? Math.round((waitedUntil.getTime() - reportedAt.getTime()) / HOUR_MS)
              : null
          }
        })
      }
    }
  }
}
