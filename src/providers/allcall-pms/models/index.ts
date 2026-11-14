import { Connection, Model } from 'mongoose'
import { ProviderRecord, providerRecordModel } from '../../record.model'
import { Action, actionModel } from './action'
import { Stage, stageModel } from './stage'

export interface Models {
  Record: Model<ProviderRecord>;
  Action: Model<Action>;
  Stage: Model<Stage>;
}

/**
 * AllCall's records on a connection, registered the first time and reused
 * after. Both are discriminators of the base every provider shares, so they
 * stay separately typed while sitting in the one collection. The names are
 * AllCall's own, so another provider's phase cannot take the same one.
 *
 * Reused rather than registered again because Mongoose refuses a second
 * registration of a name on one connection, and a runtime can be created more
 * than once against the same one — by tests, and by anything that needs the
 * records without the application around them.
 */
export function registerModels (db: Connection): Models {
  const base = providerRecordModel(db)

  return {
    Record: base,
    Action: (db.models.AllcallAction as Model<Action> | undefined) ?? actionModel(base),
    Stage: (db.models.AllcallStage as Model<Stage> | undefined) ?? stageModel(base)
  }
}
