import { Model } from 'mongoose'
import { IntegrationScope, ProviderLog } from '../../types'
import { Task } from '../../../modules/tasks/task.model'
import { Models } from '../models'

/** The connection a sync writes for, and where it writes. */
export interface SyncTarget extends IntegrationScope {
  models: Models;
  /**
   * The core's collection of work, which every provider writes alongside its
   * own records. The contract to the rest of Projense, so it is named here
   * rather than reached for through the application.
   */
  tasks: Model<Task>;
  log: ProviderLog;
}
