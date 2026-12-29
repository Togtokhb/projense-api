import { Connection, Schema, Types } from 'mongoose'
import { hashToken } from '../users/auth-token.model'
import { LANGUAGES, Language } from '../../shared/language'

/**
 * An invitation for a company to set up on Projense.
 *
 * The only way an organization comes into being. There is no route that
 * creates one — the invitation is issued by whoever can reach the server, and
 * the organization itself is created when the person at the other end sets
 * their password.
 *
 * Nothing but this row is written when an invitation goes out. Creating the
 * organization up front would leave a half-built one behind whenever somebody
 * never answered, and it would hold the name while it sat there. Writing
 * nothing at all was the other option, and it costs more than it saves: a
 * signed token carrying its own contents cannot be revoked, cannot be limited
 * to one use, and leaves no record that an invitation was ever sent.
 */
export interface OrganizationInvitation {
  _id: Types.ObjectId;
  /** The name the organization will be created with. */
  organizationName: string;
  /** Fixed here, so the link cannot be used to claim a different address. */
  email: string;
  /**
   * What the invitation is written in and the first administrator reads in,
   * named by the operator because nobody exists yet to say. Absent on rows
   * issued before it was asked for; those fall to the user model's default.
   */
  language?: Language;
  tokenHash: string;
  expiresAt: Date;
  /** Set the moment it is spent, so a second attempt finds it used. */
  usedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const invitationSchema = new Schema<OrganizationInvitation>(
  {
    organizationName: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 200 },
    language: { type: String, enum: LANGUAGES },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date }
  },
  { timestamps: true, collection: 'organization_invitations' }
)

// The lookup behind the link.
invitationSchema.index({ tokenHash: 1 }, { unique: true })
// Reading what is outstanding for an address, and superseding it.
invitationSchema.index({ email: 1 })
// Spent and expired rows are of no use; Mongo removes them. An hour after
// expiry rather than on the dot, so a request arriving just as one lapses is
// told it expired rather than that it never existed.
invitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 3600 })

export function organizationInvitationModel (connection: Connection) {
  return connection.model<OrganizationInvitation>('OrganizationInvitation', invitationSchema)
}

export { hashToken }
