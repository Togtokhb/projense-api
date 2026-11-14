import { Connection, Schema, Types } from 'mongoose'
import { ROLES, Role } from '../users/user.model'

export const TRIGGERS = [
  'health_changed',
  'insight_opened',
  'integration_failed',
  'digest'
] as const
export type AlertTrigger = typeof TRIGGERS[number]

export const SEVERITIES = ['positive', 'low', 'medium', 'high'] as const

/**
 * When somebody should be told something, and who.
 *
 * Recipients are named by role or by user, never by address. An arbitrary
 * address would turn this service into a way to send mail to anyone, and would
 * carry a customer's project data out of their organization.
 */
export interface AlertRule {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  /** Absent means every project in the organization. */
  projectId?: Types.ObjectId;

  trigger: AlertTrigger;
  condition: {
    /** For insights: the least serious finding worth sending. */
    minSeverity?: string;
    /** For health: which verdicts are worth sending. */
    statuses?: string[];
    /** For digests, in the organization's time zone. 1 is Monday. */
    dayOfWeek?: number;
    hourLocal?: number;
    minuteLocal?: number;
  };

  channel: string;
  recipients: {
    roles: Role[];
    userIds: Types.ObjectId[];
    /** People who receive reports without an account, such as executives. */
    recipientIds: Types.ObjectId[];
  };

  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const ruleSchema = new Schema<AlertRule>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId },

    trigger: { type: String, enum: TRIGGERS, required: true },
    condition: {
      minSeverity: { type: String, enum: SEVERITIES },
      statuses: [{ type: String }],
      dayOfWeek: { type: Number, min: 0, max: 6 },
      hourLocal: { type: Number, min: 0, max: 23 },
      minuteLocal: { type: Number, min: 0, max: 59 }
    },

    channel: { type: String, required: true, default: 'log' },
    recipients: {
      roles: [{ type: String, enum: ROLES }],
      userIds: [{ type: Schema.Types.ObjectId }],
      recipientIds: [{ type: Schema.Types.ObjectId }]
    },

    enabled: { type: Boolean, default: true }
  },
  { timestamps: true, collection: 'alert_rules' }
)

// The dispatcher's own query: which rules apply to what just happened.
ruleSchema.index({ orgId: 1, trigger: 1, enabled: 1 })
ruleSchema.index({ orgId: 1, projectId: 1 })

// The scheduler's, which deliberately crosses organizations: once a minute it
// asks whose report is due, for everybody. An index beginning with `orgId`
// cannot answer a question that does not name one, so this read the whole
// collection sixty times an hour — and grew with every organization that ever
// wrote a rule.
//
// The day is part of it because six days in seven the honest answer is
// "nobody", and that answer should cost nothing.
ruleSchema.index({ trigger: 1, enabled: 1, 'condition.dayOfWeek': 1 })

export function alertRuleModel (connection: Connection) {
  return connection.model<AlertRule>('AlertRule', ruleSchema)
}
