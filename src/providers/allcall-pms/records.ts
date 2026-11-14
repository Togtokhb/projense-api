import { ProviderClient, ProviderRecord } from '../types'
import { TaskStatus, TaskType } from '../../modules/tasks/task.types'

/**
 * AllCall's records: as fetched from its API, and as the mapper turns them into
 * the tasks and actions this provider stores.
 */

/** A task as AllCall returned it, with what came with it. */
export interface FetchedTask extends ProviderRecord {
  /** Provider-specific counts, e.g. `{ actions: 2 }` or `{ comments: 5 }`. */
  counts: Record<string, number>;
}

/**
 * A weighted phase of the plan.
 *
 * Already in the shared vocabulary rather than passed through a mapper,
 * because there is nothing here to interpret: no statuses to translate, no
 * dates to parse, no provider wording to keep. A name and a share of the
 * whole.
 */
export interface FetchedStage {
  externalId: string;
  name: string;
  /** What share of the whole project this phase accounts for, 0-100. */
  weightPercent: number;
  /**
   * Where the phase sits in the plan, from zero.
   *
   * The source's own sequence, kept because it is the only thing that orders
   * phases a provider has not dated — and sorting the names instead would put
   * "II үе шат" before "I үе шат" the moment a plan reaches ten phases.
   */
  order: number;
  /**
   * When the phase is meant to run, if the provider says.
   *
   * `finishDate` is the last day of the phase, not the moment it ends: a phase
   * finishing on the 30th is being worked on all through the 30th, and reading
   * it as midnight would leave that day belonging to no phase at all.
   */
  startDate?: Date;
  finishDate?: Date;
}

/**
 * Everything one read of a provider returns.
 *
 * Stages are optional because most providers have no notion of one: Jira
 * weights nothing, and a provider that cannot answer says nothing rather than
 * reporting an even split, which would be a figure nobody measured.
 */
export interface Plan {
  tasks: FetchedTask[];
  stages?: FetchedStage[];
}

/** The AllCall client as the sync sees it. */
export interface Client extends ProviderClient {
  /**
   * Returns complete records, actions included, and the weighted phases
   * they sit in when the provider has any. A client whose provider splits
   * that across several calls does the assembling itself, so the sync service
   * never has to know how many requests a provider needs.
   */
  fetchPlan(): Promise<Plan>;
}

/**
 * What AllCall's own wording is mapped onto: `IN_PROGRESS` becomes
 * `in_progress`, and the original is kept in a `source*` field so it can still
 * be displayed and a wrong mapping can be spotted.
 *
 * The vocabulary itself belongs to the core, since every provider is mapped
 * onto the same one; it is re-exported here so this file still reads as the
 * whole of what AllCall stores.
 */
export { TASK_STATUSES, TASK_TYPES } from '../../modules/tasks/task.types'
export type { TaskStatus, TaskType } from '../../modules/tasks/task.types'

export const ACTION_TYPES = [
  'progress_reported',
  'comment',
  'status_changed',
  'review'
] as const
export type ActionType = typeof ACTION_TYPES[number]

/** Whether an action is waiting on someone: AllCall's approval step. */
export const REVIEW_STATES = ['none', 'pending', 'accepted', 'rejected'] as const
export type ReviewState = typeof REVIEW_STATES[number]

export interface SourceRef {
  externalId: string;
  externalKey?: string;
  /** When the provider says the record was created and last changed. */
  createdAt?: Date;
  updatedAt?: Date;
}

export interface MappedTask {
  source: SourceRef;
  type: TaskType;
  title: string;
  description?: string;
  status: TaskStatus;
  /**
   * The item this one hangs from, by that item's external id.
   *
   * A tree, not a graph: one parent at most. Relationships that are not
   * parenthood — Jira's "blocks", a ClickUp dependency — have nowhere to go
   * here yet, and will need edges of their own rather than this field.
   */
  parentExternalId?: string;
  /**
   * The phase this work sits in, by the phase's own id.
   *
   * Containers that are not themselves work live here rather than in
   * `parentExternalId`, so the same relationship is never recorded twice. The
   * id rather than the name: a phase that is renamed is still the same phase.
   */
  stageExternalId?: string;
  /** The division within the phase, as it is called. AllCall stores no row for one. */
  groupLabel?: string;
  /**
   * Whether this is a heading rather than a piece of work.
   *
   * Required rather than optional, and not defaulted: an item counted
   * alongside its own children is counted twice, so every mapper has to say
   * which it is instead of being read as work by omission. Providers with no
   * hierarchy answer `false`.
   */
  isContainer: boolean;
  startDate?: Date;
  dueDate?: Date;
  /**
   * Only what the provider itself reports.
   *
   * Anything Projense works out — progress that has been reported but not
   * accepted, how long reviews take — belongs in metric snapshots, where it
   * carries the time it was computed. Keeping a second, derived copy on the
   * record itself is how the two come to disagree.
   */
  progress?: number;
  /** How many reported updates the provider says are awaiting a decision. */
  pendingCount?: number;
}

export interface MappedAttachment {
  name: string;
  contentType?: string;
  sizeBytes?: number;
}

export interface MappedAction {
  source: SourceRef;
  /** Which task this belongs to, by that item's external id. */
  taskExternalId: string;
  type: ActionType;
  author?: { externalId?: string; name?: string; organization?: string };
  comment?: string;
  reportedProgress?: number;
  reviewState: ReviewState;
  sourceReviewState?: string;
  /** When the pending state ended, if it has. */
  resolvedAt?: Date;
  /** Who decided, as opposed to `author`, who reported. */
  reviewer?: { externalId?: string; name?: string };
  /** The decision's own note — for a rejection, the reason it was sent back. */
  reviewComment?: string;
  attachments: MappedAttachment[];
}

/**
 * Translation from AllCall's payloads into the records above. Pure functions:
 * no network, no database, so they can be tested against a captured payload
 * alone.
 */
export interface Mapper {
  mapTask(raw: Record<string, unknown>): MappedTask | undefined;
  mapActions(raw: Record<string, unknown>): MappedAction[];
}
