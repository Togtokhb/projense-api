import { Connection, Schema, Types } from 'mongoose'
import { NormalizedTask, TASK_STATUSES, TASK_TYPES } from './task.types'

/**
 * A piece of work, whichever system it is tracked in.
 *
 * Written by the provider that collected it and read by the core: the weekly
 * report, the metrics and the agent's tools ask this collection, not a
 * provider's own. What a provider knows that nobody else does — an approval
 * waiting, a phase, a planned status — stays in its own records beside this.
 */
export interface Task extends NormalizedTask {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  /** The connection that collected it, which is what it belongs to. */
  integrationId: Types.ObjectId;

  /**
   * The parent, resolved from `source.parentExternalId` once every task of a
   * sync is stored. An id rather than a key because a join on it cannot
   * silently cross into another connection's tree.
   */
  parentId?: Types.ObjectId;

  /** Hash of the meaningful fields, used to tell a change from a re-read. */
  contentHash: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** When the content last actually changed, not when it was last fetched. */
  lastChangedAt: Date;
  /** Set when the source stopped returning this item; never deleted outright. */
  missingSince?: Date;
  lastSyncRunId?: Types.ObjectId;
}

const taskSchema = new Schema<Task>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    integrationId: { type: Schema.Types.ObjectId, required: true },

    source: {
      externalId: { type: String, required: true },
      externalKey: { type: String },
      parentExternalId: { type: String },
      containerExternalId: { type: String },
      groupLabel: { type: String }
    },

    type: { type: String, enum: TASK_TYPES, required: true },
    title: { type: String, required: true },
    description: { type: String },
    status: { type: String, enum: TASK_STATUSES, required: true },
    // Defaulted to work, because that is the answer for every provider with no
    // hierarchy, and every mapper has to state it anyway.
    isContainer: { type: Boolean, default: false },

    parentId: { type: Schema.Types.ObjectId },

    startDate: { type: Date },
    dueDate: { type: Date },
    completedAt: { type: Date },
    progress: { type: Number, min: 0, max: 100 },

    contentHash: { type: String, required: true },
    firstSeenAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    lastChangedAt: { type: Date, required: true },
    missingSince: { type: Date },
    lastSyncRunId: { type: Schema.Types.ObjectId }
  },
  // Timestamps are managed explicitly: `lastSeenAt` and `lastChangedAt` mean
  // different things, and an automatic `updatedAt` on every sync would erase
  // the difference.
  { collection: 'tasks' }
)

// The identity of a record in its source system; the basis of idempotent syncs.
taskSchema.index({ orgId: 1, integrationId: 1, 'source.externalId': 1 }, { unique: true })
// The series behind every list of work that is late or due.
taskSchema.index({ orgId: 1, projectId: 1, status: 1, dueDate: 1 })
taskSchema.index({ orgId: 1, projectId: 1, missingSince: 1 })
// What was finished in a week, which is the weekly report's first question.
taskSchema.index({ orgId: 1, projectId: 1, completedAt: 1 })
// Walking the tree, for a provider whose containers are tasks of their own.
taskSchema.index({ orgId: 1, projectId: 1, parentId: 1 })

export function taskModel (connection: Connection) {
  return connection.model<Task>('Task', taskSchema)
}
