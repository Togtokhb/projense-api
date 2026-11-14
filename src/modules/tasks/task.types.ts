/**
 * The vocabulary every provider's work is translated into.
 *
 * Declared by the core rather than by whichever provider came first: a status
 * means the same thing on a Jira issue and an AllCall node, and a reader of
 * the weekly report should not have to know which system the row came from.
 */

/**
 * Three states, because that is what every tracker agrees on. A provider's own
 * wording is kept beside its record, not here — see its own collection.
 */
export const TASK_STATUSES = ['todo', 'in_progress', 'done'] as const
export type TaskStatus = typeof TASK_STATUSES[number]

export const TASK_TYPES = ['task', 'issue', 'story', 'bug', 'epic', 'milestone'] as const
export type TaskType = typeof TASK_TYPES[number]

/**
 * What a record is called in the system it came from.
 *
 * Only what the core itself follows: the identity a sync matches on, the key
 * a report prints, the parent a tree is walked by, and the two groupings a
 * report reads work by. Everything else the provider said stays with the
 * provider.
 */
export interface TaskSourceRef {
  externalId: string;
  /** What a person calls it — `3.7`, `PROJ-123`. Planner has none. */
  externalKey?: string;
  /**
   * The task this one hangs from, by that task's external id.
   *
   * Only where the parent is itself a piece of work: a Jira epic, an AllCall
   * module.
   */
  parentExternalId?: string;
  /**
   * The grouping this work sits in that is not itself work: an AllCall stage,
   * a Jira sprint, a ClickUp list, a Planner bucket. Named, not linked — the
   * grouping is the provider's own record, numbered in its own space.
   */
  containerExternalId?: string;
  /**
   * The kind of work this is, as the source divides it up: an AllCall group,
   * a ClickUp folder. Carried as the name rather than an id, because it is
   * read to be printed; a rename in the source moves it.
   */
  groupLabel?: string;
}

/**
 * One piece of work, as every provider must be able to describe it.
 *
 * A field is here only when all four trackers can answer it and the core
 * reads it. `progress` is the exception that proves the rule: Jira has no
 * such field, so it is optional and a project tracked there measures its
 * progress by what is finished instead.
 */
export interface NormalizedTask {
  source: TaskSourceRef;
  type: TaskType;
  title: string;
  description?: string;
  status: TaskStatus;
  /**
   * Whether this is a heading rather than a piece of work. Each provider
   * answers for itself; counting a heading beside its own children counts the
   * same work twice.
   */
  isContainer: boolean;

  startDate?: Date;
  dueDate?: Date;
  /**
   * When the work became finished, as the source understands finishing.
   *
   * Worked out by the provider at sync time, because each has its own idea of
   * it — an accepted hundred-per-cent report, a `resolutiondate`, a
   * `date_closed`. Absent where a task is marked done with nothing to say when.
   */
  completedAt?: Date;
  /** Only what the provider itself reports, 0-100. */
  progress?: number;
}
