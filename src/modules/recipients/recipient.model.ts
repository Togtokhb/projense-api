import { Connection, Schema, Types } from 'mongoose'
import { DEFAULT_LANGUAGE, LANGUAGES, Language } from '../../shared/language'

export const RECIPIENT_STATUSES = ['pending', 'verified', 'unsubscribed', 'bouncing'] as const
export type RecipientStatus = typeof RECIPIENT_STATUSES[number]

/**
 * Someone who receives reports without using Projense.
 *
 * Executives are the reason this exists: the product is meant to let them read
 * a weekly email and understand a project without opening anything. They have
 * no account, so they cannot be found through the users of an organization.
 *
 * Nothing is sent until the address confirms. The realistic harm here is not an
 * attack but a typo — one wrong letter would send a customer's project data to
 * a stranger every week, and nobody would notice.
 */
export interface Recipient {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;

  name: string;
  email: string;
  /**
   * Free text such as `CEO` or `Салбарын дарга`, shown beside the name.
   * Deliberately not the role enum: these people have no permissions at all,
   * and reusing that word would suggest they do.
   */
  title?: string;
  /** What every message to this address is written in, the invitation included. */
  language: Language;

  status: RecipientStatus;
  /** Single-use, and only meaningful until it is used or expires. */
  verificationToken?: string;
  verificationSentAt?: Date;
  verifiedAt?: Date;
  /** Long-lived: it has to keep working in an email sent months ago. */
  unsubscribeToken: string;
  unsubscribedAt?: Date;

  /** Who added the address, so "where did this come from" has an answer. */
  addedBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const recipientSchema = new Schema<Recipient>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },

    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 200 },
    title: { type: String, trim: true, maxlength: 80 },
    // The default is what an address added before the field existed reads as.
    language: { type: String, enum: LANGUAGES, default: DEFAULT_LANGUAGE },

    status: { type: String, enum: RECIPIENT_STATUSES, default: 'pending' },
    verificationToken: { type: String, select: false },
    verificationSentAt: { type: Date },
    verifiedAt: { type: Date },
    unsubscribeToken: { type: String, required: true, select: false },
    unsubscribedAt: { type: Date },

    addedBy: { type: Schema.Types.ObjectId, required: true }
  },
  { timestamps: true, collection: 'recipients' }
)

// The same person may be on two organizations' lists — a consultant working
// with both — and each list is its own consent to its own data.
recipientSchema.index({ orgId: 1, email: 1 }, { unique: true })
// The lookups behind the two public links.
recipientSchema.index({ verificationToken: 1 }, { sparse: true })
recipientSchema.index({ unsubscribeToken: 1 }, { unique: true })

export function recipientModel (connection: Connection) {
  return connection.model<Recipient>('Recipient', recipientSchema)
}
