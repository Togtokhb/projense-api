import { Model, Schema } from 'mongoose'
import { FetchedStage } from '../records'
import { ProviderRecord } from '../../record.model'

/**
 * A weighted phase of a plan: "II үе шат", worth a fifth of the project.
 *
 * Kept because it cannot be worked out from the work itself. That testing
 * counts for four times as much as the opening meeting is a term of the
 * contract, and no amount of counting tasks will recover it.
 *
 * Collected by a sync, owned by a connection, and rebuilt from the source every
 * time, like AllCall's tasks and actions beside it.
 */
export interface Stage extends ProviderRecord, Omit<FetchedStage, 'externalId'> {
  kind: 'allcall_stage';
}

// No content hash. A phase has a name and a weight and nothing that has to be
// told apart from a re-read, so there is nothing for one to protect.
const stageSchema = new Schema<Stage>({
  name: { type: String, required: true },
  weightPercent: { type: Number, required: true, min: 0, max: 100 },
  order: { type: Number, required: true, default: 0 },
  startDate: { type: Date },
  finishDate: { type: Date }
})

// The identity of a phase in AllCall; the basis of an idempotent sync.
stageSchema.index(
  { orgId: 1, integrationId: 1, kind: 1, 'source.externalId': 1 },
  { unique: true, partialFilterExpression: { kind: 'allcall_stage' } }
)

export function stageModel (base: Model<ProviderRecord>) {
  return base.discriminator<Stage>('AllcallStage', stageSchema, 'allcall_stage')
}
