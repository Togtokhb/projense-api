import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { localDateKey } from '../../shared/time'
import { mailConfig, resolveChannel } from '../mail'
import { ChannelConfig, ChannelMessage } from '../mail/types'
import { AlertRule, AlertTrigger } from './rule.model'
import { unsubscribeLink } from '../mail/templates/subscription'
import { Language } from '../../shared/language'
import { MAX_ATTEMPTS, retryDelayMs } from '../../shared/retry'
import { isDuplicateKeyOn } from '../../shared/mongo-errors'

export interface AlertEvent {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  trigger: AlertTrigger;
  /** Identity of what happened, so the same thing is not sent twice. */
  subject: string;
  /**
   * The period the repeat guard counts in, when it is not the local day.
   *
   * A weekly report belongs to the week it covers, not to the morning it goes
   * out: keyed by the day, a rule moved to a second weekday would send the
   * same week twice.
   */
  periodKey?: string;
  title: string;
  body: string;
  /** Used to decide whether a rule cares about this one. */
  severity?: string;
  status?: string;
  /** A richer version of the same message, when one is worth building. */
  html?: string;
  /**
   * The language the message above is already written in.
   *
   * Carried so the unsubscribe line matches it. A Mongolian report ending in
   * an English sentence reads like somebody else wrote the last line.
   */
  language: Language;
}

export interface DispatchResult {
  sent: number;
  skipped: number;
  duplicates: number;
  failed: number;
}

const SEVERITY_RANK: Record<string, number> = { positive: 0, low: 1, medium: 2, high: 3 }

/**
 * Sends an event to whoever asked to hear about it.
 *
 * Two things keep this from becoming noise. A rule only matches when its
 * condition says the event is worth hearing about, and the delivery record's
 * unique key means the same event reaches a person once however many times the
 * sync runs.
 */
export async function dispatch (
  fastify: FastifyInstance,
  event: AlertEvent,
  at: Date = new Date()
): Promise<DispatchResult> {
  const rules = await fastify.models.AlertRule.find({
    orgId: event.orgId,
    trigger: event.trigger,
    enabled: true,
    // A rule without a project speaks for every project in the organization.
    $or: [{ projectId: event.projectId }, { projectId: { $exists: false } }]
  })

  const result: DispatchResult = { sent: 0, skipped: 0, duplicates: 0, failed: 0 }
  const periodKey = event.periodKey ?? localDateKey(at, fastify.config.TIMEZONE)
  // Who has already been told, this call, on this channel. Two rules covering
  // one project is how a second audience is reached; where they overlap, the
  // same person would be sent the same message twice over.
  const told = new Set<string>()

  for (const rule of rules) {
    if (!matches(rule, event)) continue

    const resolved = await resolveRecipients(fastify, rule)
    if (resolved.length === 0) {
      // Nobody to tell. Worth recording: a rule that reaches no one looks like
      // a working rule from the outside.
      await record(fastify, rule, event, periodKey, [], 'skipped', undefined, 'No active recipients', result)
      continue
    }

    const recipients = resolved.filter((target) => !told.has(`${rule.channel}|${target.email}`))
    const repeated = resolved.length - recipients.length

    if (recipients.length === 0) {
      await record(
        fastify, rule, event, periodKey, [], 'skipped', undefined,
        'Every recipient already had this from another rule', result
      )
      continue
    }

    const channelConfig = mailConfig(fastify)
    const { channel, usable } = resolveChannel(rule.channel, channelConfig)

    try {
      const written = await record(
        fastify,
        rule,
        event,
        periodKey,
        recipients.map((target) => target.email),
        usable ? 'sent' : 'skipped',
        usable ? undefined : `Channel ${rule.channel} is not configured here`,
        repeated > 0 ? `${repeated} of its recipients already had this from another rule` : undefined,
        result
      )

      // Claimed first, then sent: if the record cannot be written the message
      // has already been sent by someone else, and sending again would be the
      // repetition this design exists to prevent.
      if (written && usable) {
        // Claimed before the send, not after: a send that throws is retried
        // from the row it already wrote, and a later rule must not take that
        // as its cue to send the same thing again.
        for (const target of recipients) told.add(`${rule.channel}|${target.email}`)

        await deliver(
          fastify,
          recipients,
          { subject: event.title, text: event.body, html: event.html },
          event.language,
          channel,
          channelConfig
        )
      }
    } catch (err) {
      result.failed++
      fastify.log.error({ err, ruleId: rule._id }, 'alert could not be delivered')

      // Marked for a second attempt rather than simply recorded as lost. The
      // row already holds the message, so trying again costs a send and
      // nothing else — no figures are read and no model is paid again.
      await fastify.models.AlertDelivery.updateOne(
        { orgId: event.orgId, ruleId: rule._id, subject: event.subject, periodKey },
        // `attempts` is not raised here: the row was created for this one.
        // A later attempt counts itself when it claims the row.
        {
          $set: {
            status: 'failed',
            lastError: (err as Error).message,
            nextAttemptAt: new Date(at.getTime() + retryDelayMs(1)!)
          }
        }
      )
    }
  }

  return result
}

/**
 * How long a claimed attempt may run before somebody else may take it back. An
 * instance that stops mid-send would otherwise hold the row for good, leaving
 * the message nobody received as the one nobody can resend.
 */
const STUCK_AFTER_MS = 10 * 60 * 1000

/**
 * Sends again what failed to send. The row already holds the message, so this
 * costs one send and reads nothing. Who it goes to is resolved afresh, because
 * somebody who unsubscribed in the meantime has said what they want.
 */
export async function retryFailedDeliveries (
  fastify: FastifyInstance,
  at: Date = new Date(),
  budget = 10
): Promise<{ sent: number; failed: number; abandoned: number }> {
  const outcome = { sent: 0, failed: 0, abandoned: 0 }

  for (let worked = 0; worked < budget; worked++) {
    // Claimed by the same update that reads it, so two instances cannot both
    // pick up one message. A claim that is never released becomes due again by
    // the same field, which is why `sending` is among the states taken.
    const delivery = await fastify.models.AlertDelivery.findOneAndUpdate(
      {
        status: { $in: ['failed', 'sending'] },
        attempts: { $lt: MAX_ATTEMPTS },
        nextAttemptAt: { $lte: at }
      },
      {
        $set: { status: 'sending', nextAttemptAt: new Date(at.getTime() + STUCK_AFTER_MS) },
        $inc: { attempts: 1 }
      },
      { returnDocument: 'after', sort: { nextAttemptAt: 1 } }
    )
    if (!delivery) break

    const rule = await fastify.models.AlertRule.findOne({
      _id: delivery.ruleId,
      orgId: delivery.orgId
    })

    const config = mailConfig(fastify)
    const { channel, usable } = rule
      ? resolveChannel(rule.channel, config)
      : { channel: undefined, usable: false }

    if (!rule || !usable) {
      // The rule it belonged to is gone, or its channel no longer works. There
      // is nothing a later attempt would do differently.
      await abandon(fastify, delivery._id, rule ? 'Channel is not configured' : 'Rule is gone')
      outcome.abandoned++
      continue
    }

    try {
      const recipients = await resolveRecipients(fastify, rule)
      if (recipients.length === 0) {
        await abandon(fastify, delivery._id, 'No active recipients')
        outcome.abandoned++
        continue
      }

      await deliver(
        fastify,
        recipients,
        { subject: delivery.title, text: delivery.body, html: delivery.html },
        delivery.language,
        channel!,
        config
      )

      await fastify.models.AlertDelivery.updateOne(
        { _id: delivery._id },
        {
          $set: {
            status: 'sent',
            sentAt: at,
            recipients: recipients.map((target) => target.email)
          },
          $unset: { nextAttemptAt: '', lastError: '' }
        }
      )
      outcome.sent++
    } catch (err) {
      // Only when there is an attempt left to make. A time on a row that can
      // no longer be claimed says somebody is coming back for it.
      const wait = delivery.attempts < MAX_ATTEMPTS
        ? retryDelayMs(delivery.attempts)
        : undefined
      await fastify.models.AlertDelivery.updateOne(
        { _id: delivery._id },
        wait === undefined
          ? { $set: { status: 'failed', lastError: (err as Error).message }, $unset: { nextAttemptAt: '' } }
          : {
              $set: {
                status: 'failed',
                lastError: (err as Error).message,
                nextAttemptAt: new Date(at.getTime() + wait)
              }
            }
      )
      outcome.failed++
      fastify.log.warn(
        { err, deliveryId: delivery._id.toHexString(), attempts: delivery.attempts },
        'an alert could not be sent again'
      )
    }
  }

  return outcome
}

/** Stops trying: the row keeps what happened, and nothing picks it up again. */
async function abandon (
  fastify: FastifyInstance,
  id: Types.ObjectId,
  reason: string
): Promise<void> {
  await fastify.models.AlertDelivery.updateOne(
    { _id: id },
    { $set: { status: 'failed', lastError: reason }, $unset: { nextAttemptAt: '' } }
  )
}

/** Whether a rule cares about this particular event. */
function matches (rule: AlertRule, event: AlertEvent): boolean {
  if (rule.trigger === 'insight_opened' && rule.condition.minSeverity) {
    const wanted = SEVERITY_RANK[rule.condition.minSeverity] ?? 0
    const actual = SEVERITY_RANK[event.severity ?? 'low'] ?? 0
    if (actual < wanted) return false
  }

  if (rule.trigger === 'health_changed' && rule.condition.statuses?.length) {
    if (!event.status || !rule.condition.statuses.includes(event.status)) return false
  }

  return true
}

/**
 * The addresses a rule points at.
 *
 * Everything is resolved inside the organization: its users by role or by id,
 * and the addresses on its own list. A rule cannot name an address directly, so
 * it cannot reach one that has not been added and confirmed.
 */
interface Target {
  email: string;
  /** Present for people without an account: their way out of the list. */
  unsubscribeToken?: string;
}

async function resolveRecipients (
  fastify: FastifyInstance,
  rule: AlertRule
): Promise<Target[]> {
  const targets: Target[] = []

  const conditions: Record<string, unknown>[] = []
  if (rule.recipients?.roles?.length) conditions.push({ role: { $in: rule.recipients.roles } })
  if (rule.recipients?.userIds?.length) conditions.push({ _id: { $in: rule.recipients.userIds } })

  if (conditions.length > 0) {
    const users = await fastify.models.User
      .find({ orgId: rule.orgId, status: 'active', $or: conditions })
      .select('email')
    targets.push(...users.map((user) => ({ email: user.email })))
  }

  if (rule.recipients?.recipientIds?.length) {
    // Only addresses that have confirmed. Someone who never answered, or who
    // has since asked to stop, is left out here rather than at the door of the
    // mail service.
    const recipients = await fastify.models.Recipient
      .find({
        _id: { $in: rule.recipients.recipientIds },
        orgId: rule.orgId,
        status: 'verified'
      })
      .select('email unsubscribeToken')
    targets.push(...recipients.map((recipient) => ({
      email: recipient.email,
      unsubscribeToken: recipient.unsubscribeToken
    })))
  }

  // An address reachable both ways is written to once, and as a user: an
  // account holder leaves through their own settings, not a link.
  const seen = new Set<string>()
  return targets.filter((target) => {
    if (seen.has(target.email)) return false
    seen.add(target.email)
    return true
  })
}

/**
 * Sends the message.
 *
 * Everyone with an account shares one send. Everyone without gets their own,
 * because the way out at the bottom has to be theirs — a shared link would let
 * one reader remove another.
 */
async function deliver (
  fastify: FastifyInstance,
  targets: Target[],
  message: { subject: string; text: string; html?: string },
  language: Language,
  channel: { send(message: ChannelMessage, config: ChannelConfig): Promise<void> },
  config: ChannelConfig
): Promise<void> {
  const internal = targets.filter((target) => !target.unsubscribeToken)
  const external = targets.filter((target) => target.unsubscribeToken)

  if (internal.length > 0) {
    await channel.send({ to: internal.map((target) => target.email), ...message }, config)
  }

  for (const target of external) {
    // The language of the message it is being stuck to the bottom of.
    const leaving = unsubscribeLink(language, fastify.config.APP_URL, target.unsubscribeToken!)
    await channel.send({
      to: [target.email],
      subject: message.subject,
      text: message.text + leaving.text,
      html: message.html ? message.html + leaving.html : undefined
    }, config)
  }
}

/**
 * Claims the right to send. Returns false when somebody already has.
 */
async function record (
  fastify: FastifyInstance,
  rule: AlertRule,
  event: AlertEvent,
  periodKey: string,
  recipients: string[],
  status: 'sent' | 'skipped',
  lastError: string | undefined,
  warning: string | undefined,
  result: DispatchResult
): Promise<boolean> {
  try {
    await fastify.models.AlertDelivery.create({
      orgId: event.orgId,
      projectId: event.projectId,
      ruleId: rule._id,
      subject: event.subject,
      periodKey,
      channel: rule.channel,
      recipients,
      title: event.title,
      body: event.body,
      html: event.html,
      language: event.language,
      status,
      attempts: 1,
      lastError,
      warning,
      sentAt: status === 'sent' ? new Date() : undefined
    })

    if (status === 'sent') result.sent++
    else result.skipped++

    return true
  } catch (err) {
    if (isDuplicateKeyOn(err, 'periodKey')) {
      // Already sent for this occasion. This is the ordinary case on a sync
      // that runs several times a day, not an error.
      result.duplicates++
      return false
    }
    throw err
  }
}
