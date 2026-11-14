import { z } from 'zod'
import { McpToolDefinition } from './tool.types'
import { dayBounds, localDateKey, reportWeeks } from '../../shared/time'
import { Task } from '../../modules/tasks/task.model'

const DAY_MS = 24 * 60 * 60 * 1000

const VIEWS = ['completed', 'in_progress', 'due'] as const

/**
 * The work behind the numbers, by name, for a weekly report.
 *
 * In the core rather than with a provider: every task system has work with a
 * name, a status and a due date, and a question asked of all of them should
 * not be answered four times. What only one system knows — an approval
 * waiting, a phase, a planned status — stays with that provider's own tools.
 */
const tool: McpToolDefinition = {
  name: 'list_tasks',
  title: 'Tasks by week',
  description:
    'Tasks by name for a weekly report. "completed": finished during the reporting week, ' +
    'Monday to Sunday — the previous week unless weekOf names another; daysLate compares the ' +
    'day it was finished with the due date. "due": unfinished tasks due in the week after the ' +
    'reporting week, which by default is this week. "in_progress": tasks under way now; weekOf ' +
    'does not apply.',
  inputShape: {
    view: z.enum(VIEWS),
    weekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      .describe('Any day of the reporting week, YYYY-MM-DD. Omitted means last week'),
    limit: z.number().int().min(1).max(100).default(30)
  },

  async run ({ scope, models, timeZone }, args) {
    const view = args.view as typeof VIEWS[number]
    const limit = (args.limit as number) ?? 30
    const now = new Date()
    const today = dayBounds(now, timeZone)

    const { reporting, plan } = reportWeeks(now, timeZone, { weekOf: args.weekOf as string | undefined })

    // The same work the metrics count: what the source still returns, and not
    // headings, whose figures repeat their children's.
    const active = {
      orgId: scope.orgId,
      projectId: scope.projectId,
      missingSince: { $exists: false },
      isContainer: { $ne: true }
    }

    const row = (task: Task) => ({
      key: task.source.externalKey ?? null,
      title: task.title,
      status: task.status,
      progress: task.progress ?? null,
      dueDate: task.dueDate?.toISOString().slice(0, 10) ?? null,
      // The same rule as the tasks_overdue metric: due before today, locally.
      overdue: task.status !== 'done' && task.dueDate !== undefined && task.dueDate < today.start,
      ...(task.completedAt
        ? {
            completedAt: task.completedAt.toISOString(),
            daysLate: task.dueDate
              ? Math.round(
                (dateOnly(localDateKey(task.completedAt, timeZone)).getTime() - task.dueDate.getTime()) / DAY_MS
              )
              : null
          }
        : {})
    })

    // When work was finished is stored, worked out by whichever provider
    // collected it — so a week's closures are a range query rather than a
    // reader's own reading of the provider's records.
    const filter = view === 'completed'
      ? { ...active, status: 'done', completedAt: { $gte: reporting.start, $lt: reporting.end } }
      : view === 'in_progress'
        ? { ...active, status: 'in_progress' }
        : {
            ...active,
            status: { $ne: 'done' },
            dueDate: { $gte: dateOnly(plan.firstDay), $lte: dateOnly(plan.lastDay) }
          }

    const sort: Record<string, 1> = view === 'completed'
      ? { completedAt: 1 }
      : { dueDate: 1, 'source.externalKey': 1 }

    const [total, tasks] = await Promise.all([
      models.Task.countDocuments(filter as never),
      models.Task.find(filter as never).sort(sort).limit(limit)
    ])

    return {
      view,
      // Which week was read, on every view: 'due' looks at the week after
      // the one being reported on, and the two are a week apart.
      period: view === 'in_progress'
        ? null
        : view === 'due'
          ? { from: plan.firstDay, to: plan.lastDay }
          : { from: reporting.firstDay, to: reporting.lastDay },
      total,
      truncated: total > limit,
      items: tasks.map((task) => row(task))
    }
  }
}

/** A date-only value as the providers store it, midnight UTC of that date. */
function dateOnly (key: string): Date {
  return new Date(`${key}T00:00:00Z`)
}

export default tool
