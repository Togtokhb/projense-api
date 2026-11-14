import { Model, Schema, Types } from 'mongoose'
import { ACTION_TYPES, MappedAction, REVIEW_STATES } from '../records'
import { ProviderRecord } from '../../record.model'

/**
 * Something that happened on a task: a reported update, a comment, a review.
 * This is where the record of who did what, and how long it waited for a
 * decision, comes from.
 */
export interface Action extends ProviderRecord, Omit<MappedAction, 'taskExternalId'> {
  kind: 'allcall_action';
  /** The task it happened on, in the core's collection rather than this one. */
  taskId: Types.ObjectId;

  contentHash: string;
  lastChangedAt: Date;
}

const actionSchema = new Schema<Action>({
  taskId: { type: Schema.Types.ObjectId, required: true },

  type: { type: String, enum: ACTION_TYPES, required: true },
  author: {
    externalId: { type: String },
    name: { type: String },
    organization: { type: String }
  },
  comment: { type: String },
  reportedProgress: { type: Number },
  reviewState: { type: String, enum: REVIEW_STATES, required: true },
  sourceReviewState: { type: String },
  resolvedAt: { type: Date },
  reviewer: {
    externalId: { type: String },
    name: { type: String }
  },
  reviewComment: { type: String },
  attachments: [{
    name: { type: String, required: true },
    contentType: { type: String },
    sizeBytes: { type: Number }
  }],

  contentHash: { type: String, required: true },
  lastChangedAt: { type: Date, required: true }
})

// An action is identified by its id within its task: providers only promise
// that an action id is unique inside the record it belongs to, so two tasks
// may each return an action numbered 1.
actionSchema.index(
  { orgId: 1, taskId: 1, 'source.externalId': 1 },
  { unique: true, partialFilterExpression: { kind: 'allcall_action' } }
)
// The query behind "what is waiting, and since when".
actionSchema.index(
  { orgId: 1, projectId: 1, reviewState: 1, 'source.createdAt': 1 },
  { partialFilterExpression: { kind: 'allcall_action' } }
)
actionSchema.index(
  { orgId: 1, taskId: 1, 'source.createdAt': -1 },
  { partialFilterExpression: { kind: 'allcall_action' } }
)

export function actionModel (base: Model<ProviderRecord>) {
  return base.discriminator<Action>('AllcallAction', actionSchema, 'allcall_action')
}
