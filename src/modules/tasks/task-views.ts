import { Model, Types } from 'mongoose'
import { dayBounds, localDateKey, reportWeeks } from '../../shared/time'
import { TaskNote } from '../../providers/types'
import { Task } from './task.model'

const DAY_MS = 24 * 60 * 60 * 1000

export const TASK_VIEWS = ['completed', 'in_progress', 'due', 'planned', 'overdue'] as const
export type TaskView = typeof TASK_VIEWS[number]

export interface TaskViewOptions {
  view: TaskView;
  timeZone: string;
  now: Date;
  /** Any day of the reporting week, `YYYY-MM-DD`. Omitted means the last complete one. */
  weekOf?: string;
  limit: number;
  /**
   * Notes on the tasks found, keyed by task id. It adds to a row and nothing
   * else: which tasks are listed, and in what order, is decided here.
   */
  annotate?: (tasks: Task[]) => Promise<Map<string, TaskNote>>;
}

export type TaskRow = ReturnType<typeof taskRow>

/**
 * The work behind the numbers, by name, a week at a time.
 *
 * One reading for everything that lists tasks — the agent's tool and the
 * weekly email — so the two cannot disagree about which week a task belongs
 * to or what counts as overdue.
 */
export async function readTaskView (
  tasks: Model<Task>,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  { view, timeZone, now, weekOf, limit, annotate }: TaskViewOptions
) {
  const today = dayBounds(now, timeZone)
  const { reporting, plan } = reportWeeks(now, timeZone, { weekOf })

  // The same work the metrics count: what the source still returns, and not
  // headings, whose figures repeat their children's.
  const active = {
    orgId: scope.orgId,
    projectId: scope.projectId,
    missingSince: { $exists: false },
    isContainer: { $ne: true }
  }
  const planWeek = { $gte: dateOnly(plan.firstDay), $lte: dateOnly(plan.lastDay) }
  const unfinished = { ...active, status: { $ne: 'done' } }

  const filters: Record<TaskView, object> = {
    // When work was finished is stored, worked out by whichever provider
    // collected it — so a week's closures are a range query rather than a
    // reader's own reading of the provider's records.
    completed: { ...active, status: 'done', completedAt: { $gte: reporting.start, $lt: reporting.end } },
    in_progress: { ...active, status: 'in_progress' },
    due: { ...unfinished, dueDate: planWeek },
    // Work dated at one end only is placed by the date it has: an open-ended
    // task would otherwise be planned in every week after it started.
    planned: {
      ...unfinished,
      $or: [
        { startDate: { $lte: planWeek.$lte }, dueDate: { $gte: planWeek.$gte } },
        { startDate: { $exists: false }, dueDate: planWeek },
        { dueDate: { $exists: false }, startDate: planWeek }
      ]
    },
    overdue: { ...unfinished, dueDate: { $lt: today.start } }
  }
  const filter = filters[view]

  const sort: Record<string, 1> = view === 'completed'
    ? { completedAt: 1 }
    : { dueDate: 1, 'source.externalKey': 1 }

  const [total, found] = await Promise.all([
    tasks.countDocuments(filter as never),
    tasks.find(filter as never).sort(sort).limit(limit)
  ])

  const notes = annotate ? await annotate(found) : undefined

  return {
    view,
    // Which week was read: 'due' and 'planned' look at the week after the
    // one being reported on, and the two are a week apart.
    period: view === 'in_progress' || view === 'overdue'
      ? null
      : view === 'completed'
        ? { from: reporting.firstDay, to: reporting.lastDay }
        : { from: plan.firstDay, to: plan.lastDay },
    total,
    truncated: total > limit,
    items: found.map((task) => taskRow(task, today, timeZone, notes?.get(task._id.toHexString())))
  }
}

function taskRow (task: Task, today: { start: Date; key: string }, timeZone: string, note?: TaskNote) {
  // The same rule as the tasks_overdue metric: due before today, locally.
  const overdue = task.status !== 'done' && task.dueDate != null && task.dueDate < today.start

  return {
    key: task.source.externalKey ?? null,
    title: task.title,
    status: task.status,
    progress: task.progress ?? null,
    startDate: task.startDate?.toISOString().slice(0, 10) ?? null,
    dueDate: task.dueDate?.toISOString().slice(0, 10) ?? null,
    overdue,
    ...(overdue
      ? { daysOverdue: Math.round((dateOnly(today.key).getTime() - task.dueDate!.getTime()) / DAY_MS) }
      : {}),
    ...(note ? { note } : {}),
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
  }
}

/** A date-only value as the providers store it, midnight UTC of that date. */
function dateOnly (key: string): Date {
  return new Date(`${key}T00:00:00Z`)
}
