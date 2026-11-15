import { z } from 'zod'
import { McpToolDefinition } from './tool.types'
import { TASK_VIEWS, TaskView, readTaskView } from '../../modules/tasks/task-views'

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
    'reporting week, which by default is this week. "planned": unfinished tasks scheduled in ' +
    'that same week — every one whose start-to-due dates overlap it, so work that started ' +
    'earlier or is due later is included. "in_progress": tasks under way now. "overdue": ' +
    'unfinished tasks due before today, with daysOverdue. weekOf does not apply to the last two.',
  inputShape: {
    view: z.enum(TASK_VIEWS),
    weekOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
      .describe('Any day of the reporting week, YYYY-MM-DD. Omitted means last week'),
    limit: z.number().int().min(1).max(100).default(30)
  },

  run ({ scope, models, timeZone }, args) {
    return readTaskView(models.Task, scope, {
      view: args.view as TaskView,
      timeZone,
      now: new Date(),
      weekOf: args.weekOf as string | undefined,
      limit: (args.limit as number) ?? 30
    })
  }
}

export default tool
