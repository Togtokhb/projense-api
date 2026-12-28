import { Connection, Schema, Types } from 'mongoose'
import { DEFAULT_LANGUAGE, LANGUAGES, Language } from '../../shared/language'

/**
 * Roles are hierarchical: each includes the permissions of the ones after it.
 *
 * `admin` is the top. There is no role above it because there was nothing for
 * one to do: an owner had no screen of its own, and earned its existence only
 * by being the role that could hand out its own role. Any number of people can
 * be an admin, and they administer each other.
 */
export const ROLES = ['admin', 'manager', 'viewer'] as const
export type Role = typeof ROLES[number]

/**
 * `invited` is an account that exists but has never been used: somebody has
 * been asked to join and has not yet set a password. It is deliberately not
 * `active`, so the ordinary check in `authenticate` keeps it out of the API
 * without a rule of its own.
 */
export const USER_STATUSES = ['invited', 'active', 'disabled'] as const
export type UserStatus = typeof USER_STATUSES[number]

export interface User {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  email: string;
  /**
   * Absent until the person sets one.
   *
   * Nobody but its owner ever knows a password here: an invitation carries a
   * link, not a password somebody had to be told.
   */
  passwordHash?: string;
  name: string;
  role: Role;
  status: UserStatus;
  /** What every message to this person is written in. */
  language: Language;
  invitedBy?: Types.ObjectId;
  /**
   * When the password was last set.
   *
   * Read on every authenticated request: a token issued before this is
   * refused, so a reset ends whatever sessions were already open.
   */
  passwordChangedAt?: Date;
  lastLoginAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<User>(
  {
    orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    // Never returned by default: callers must opt in with .select('+passwordHash')
    passwordHash: { type: String, select: false },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, enum: ROLES, required: true },
    status: { type: String, enum: USER_STATUSES, default: 'active' },
    // The default is what an account created before the field existed reads as.
    language: { type: String, enum: LANGUAGES, default: DEFAULT_LANGUAGE },
    invitedBy: { type: Schema.Types.ObjectId },
    passwordChangedAt: { type: Date },
    lastLoginAt: { type: Date }
  },
  { timestamps: true, collection: 'users' }
)

// A user belongs to exactly one organization, so an address identifies an
// account globally. Revisit this if multi-organization membership is added.
userSchema.index({ email: 1 }, { unique: true })

export function userModel (connection: Connection) {
  return connection.model<User>('User', userSchema)
}
