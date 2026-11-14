import { Model, Types } from 'mongoose'
import { Task } from '../../../modules/tasks/task.model'

/** The core's collection of work: every provider writes what it collected here. */
export type CoreTasks = Model<Task>

/**
 * What one connection collected: AllCall's records are counted per connection,
 * since every record carries the connection it came from.
 */
export interface ConnectionScope {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  integrationId: Types.ObjectId;
}

/**
 * Which stored records count as work that exists today.
 *
 * One definition, used by everything that counts: two aggregations that each
 * spelled it out drifted apart the moment headings had to be excluded, and the
 * two figures they produced were the same quantity with different answers.
 *
 * Records the source stopped returning are left out — they are kept for
 * history, not counted as work that still exists, and this is also how work
 * dropped from the plan leaves the totals — and so are headings, whose
 * figures are rolled up from their children. Counting a heading beside its own
 * children counts the same work twice: it would put this provider's totals at
 * 68 where the provider itself says 59, and inflate every ratio built on them.
 *
 * Read from the core's collection, where every provider writes the work it
 * collected. The connection named in the scope is what keeps one provider's
 * rows out of another's figures.
 */
export function activeTasks (scope: ConnectionScope) {
  return {
    ...scope,
    missingSince: { $exists: false },
    isContainer: { $ne: true }
  }
}

/**
 * The same, for the updates on that work. Headings have none of their own.
 * These are AllCall's own records, so the kind is stated: every kind shares
 * one collection and an aggregation is where Mongoose does not add it for us.
 */
export function visibleActions (scope: ConnectionScope) {
  return {
    ...scope,
    kind: 'allcall_action' as const,
    missingSince: { $exists: false }
  }
}
