import { Connection, Schema, Types } from 'mongoose'
import { Role } from '../users/user.model'

/**
 * Who did it.
 *
 * Three kinds, because three kinds of person reach this system. A signed-in
 * user is the ordinary case. A report recipient has no account at all and acts
 * through a link in an email. And a failed sign-in has nobody: the address
 * typed into the form is a claim nobody has proved, so it is recorded as the
 * thing acted upon rather than as the actor.
 */
export interface AuditActor {
  kind: 'user' | 'recipient' | 'anonymous';
  userId?: Types.ObjectId;
  /**
   * Copied rather than looked up later. A disabled user, a removed recipient
   * and a renamed address all still have to read as a name months afterwards —
   * an entry that resolves to nothing is an entry nobody can act on.
   */
  email?: string;
  role?: Role;
}

export interface AuditResource {
  type: string;
  id?: Types.ObjectId;
  /** Frozen for the same reason as the actor's address. */
  name?: string;
}

/**
 * One thing a person did.
 *
 * Append-only by intent: nothing in this codebase updates or removes an entry,
 * and there is no route that can. That is the whole of the guarantee, and it
 * is worth saying plainly rather than calling the log immutable: anyone who
 * can reach the database directly can still change what is here. A role with
 * insert-only rights on this collection would close that, and the deployment
 * does not use one.
 *
 * The machine's own work is deliberately absent. Syncs, metric collection and
 * sent reports already keep fuller records of their own; copying them here
 * would bury the handful of human decisions in thousands of machine rows. What
 * is recorded is the moment a person asked for that work — the request, not
 * its execution, which `context.syncRunId` points at.
 */
export interface AuditLog {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  at: Date;

  actor: AuditActor;
  /** What was done, in the product's words rather than HTTP's. */
  action: string;
  resource: AuditResource;

  request: {
    method: string;
    /** The pattern, not the filled-in path: `/api/users/:id`. */
    route: string;
    statusCode: number;
    ip?: string;
    userAgent?: string;
  };

  /** Only where it is worth the storage and safe to keep. */
  change?: { before?: unknown; after?: unknown };
  context?: { syncRunId?: Types.ObjectId };
}

const actorSchema = new Schema<AuditActor>({
  kind: { type: String, enum: ['user', 'recipient', 'anonymous'], required: true },
  userId: { type: Schema.Types.ObjectId },
  email: { type: String },
  role: { type: String }
}, { _id: false })

// `id: false` as well as `_id: false`: Mongoose puts an `id` virtual on every
// schema, and it would shadow the real path of that name on the way back out —
// the value stores correctly and reads as undefined.
const resourceSchema = new Schema<AuditResource>({
  type: { type: String, required: true },
  id: { type: Schema.Types.ObjectId },
  name: { type: String }
}, { _id: false, id: false })

const auditSchema = new Schema<AuditLog>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    at: { type: Date, required: true },

    actor: { type: actorSchema, required: true },
    action: { type: String, required: true },
    resource: { type: resourceSchema, required: true },

    request: {
      method: { type: String, required: true },
      route: { type: String, required: true },
      statusCode: { type: Number, required: true },
      ip: { type: String },
      userAgent: { type: String }
    },

    /**
     * Nested paths rather than a sub-schema: the envelope is still fixed to
     * these two keys, and nothing else can be stored under it. A sub-schema
     * does the same, but makes the value a Mongoose subdocument — which this
     * one did not hydrate back at all, and which would trip anybody who later
     * spread it to read the fields.
     */
    change: {
      before: { type: Schema.Types.Mixed },
      after: { type: Schema.Types.Mixed }
    },
    context: { syncRunId: { type: Schema.Types.ObjectId } }
  },
  { collection: 'audit_logs' }
)

// Every 3index starts with the organization: the boundary between tenants is
// the one thing a query must never be able to leave by accident.
auditSchema.index({ orgId: 1, at: -1 })
auditSchema.index({ orgId: 1, 'actor.userId': 1, at: -1 })
auditSchema.index({ orgId: 1, 'resource.id': 1, at: -1 })
auditSchema.index({ orgId: 1, action: 1, at: -1 })

export function auditLogModel (connection: Connection) {
  return connection.model<AuditLog>('AuditLog', auditSchema)
}
