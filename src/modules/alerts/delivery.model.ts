import { Connection, Schema, Types } from 'mongoose'
import { LANGUAGES, Language } from '../../shared/language'

/** One language's version of what was sent. */
export interface DeliveryMessage {
  title: string;
  /** The plain-text part. */
  body: string;
  /**
   * And the rich part, where one was built — today only the weekly report. A
   * second attempt sends it again, and a report arriving as bare text the
   * second time reads like something broke.
   */
  html?: string;
}

/**
 * A record of one thing sent to one set of people, once.
 *
 * The unique key is what stops a report repeating: a sync that runs ten times
 * in a day still produces one message about a health change, because the second
 * attempt collides with the first.
 */
export interface AlertDelivery {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  projectId?: Types.ObjectId;
  ruleId: Types.ObjectId;

  /** What the message was about, e.g. `health_changed:at_risk`. */
  subject: string;
  /** Which occasion, e.g. a local date. Together with `subject` it is the identity. */
  periodKey: string;

  channel: string;
  recipients: string[];
  /** For the list of deliveries: the default language's title, or the first there is. */
  title: string;
  /**
   * The message in every language its readers needed, kept so a second
   * attempt sends each reader the same thing again.
   */
  messages?: Partial<Record<Language, DeliveryMessage>>;
  /**
   * How a row was written before `messages`: one language for everybody.
   * No longer written; read only to retry a row left failed across the change.
   */
  body?: string;
  html?: string;
  language?: Language;

  status: 'sent' | 'failed' | 'skipped' | 'sending';
  attempts: number;
  lastError?: string;
  /**
   * Why nothing was sent, or not everything, when nothing broke: a rule with
   * nobody left on it, or people who already had this from another rule.
   *
   * Apart from `lastError` because the two read differently. Something that
   * failed is worth somebody's attention tonight; something the product
   * declined to repeat is worth knowing and nothing more.
   */
  warning?: string;
  /**
   * When it is worth trying again, or — while `sending` — when an attempt that
   * never finished may be taken back. One field, because both ask whether
   * somebody may pick this up now.
   */
  nextAttemptAt?: Date;
  sentAt?: Date;
  createdAt: Date;
}

const messageSchema = new Schema<DeliveryMessage>(
  {
    title: { type: String, required: true },
    body: { type: String, required: true },
    html: { type: String }
  },
  { _id: false }
)

const messagesSchema = new Schema(
  Object.fromEntries(LANGUAGES.map((language) => [language, { type: messageSchema }])),
  { _id: false }
)

const deliverySchema = new Schema<AlertDelivery>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId },
    ruleId: { type: Schema.Types.ObjectId, required: true },

    subject: { type: String, required: true },
    periodKey: { type: String, required: true },

    channel: { type: String, required: true },
    recipients: [{ type: String }],
    title: { type: String, required: true },
    messages: { type: messagesSchema },
    body: { type: String },
    html: { type: String },
    language: { type: String, enum: LANGUAGES },

    status: {
      type: String,
      enum: ['sent', 'failed', 'skipped', 'sending'],
      default: 'sent'
    },
    attempts: { type: Number, default: 1 },
    lastError: { type: String },
    warning: { type: String },
    nextAttemptAt: { type: Date },
    sentAt: { type: Date },
    createdAt: { type: Date, default: () => new Date() }
  },
  { collection: 'alert_deliveries' }
)

// One message per rule, per subject, per occasion.
deliverySchema.index({ orgId: 1, ruleId: 1, subject: 1, periodKey: 1 }, { unique: true })
deliverySchema.index({ orgId: 1, createdAt: -1 })
// A project's own page asks for its deliveries every time it opens.
deliverySchema.index({ orgId: 1, projectId: 1, createdAt: -1 })
// The retry query: what is due to be tried again, oldest first.
deliverySchema.index({ status: 1, nextAttemptAt: 1 })

export function alertDeliveryModel (connection: Connection) {
  return connection.model<AlertDelivery>('AlertDelivery', deliverySchema)
}
