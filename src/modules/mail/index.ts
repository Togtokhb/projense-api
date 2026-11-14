import { FastifyInstance } from 'fastify'
import { ChannelConfig, ChannelDefinition, MailTransport } from './types'
import emailChannel from './email'
import logChannel from './log'

/**
 * How this application sends a message to a person.
 *
 * Its own module rather than a corner of `alerts`, because two
 * unrelated things send mail: the alert rules — reports, findings, a
 * failing connection — and the account messages, which are an invitation and a
 * password reset. The second kind answers no rule and is recorded in no
 * delivery; it only needed somewhere to hand a message to.
 *
 * Not in `shared` either. Everything there is a pure function that has never
 * heard of Fastify; this reads configuration and calls out over the network.
 */

/**
 * Every channel this installation can use.
 *
 * `log` is always present so the dispatcher has somewhere to fall back to: a
 * deployment without a delivery service still records what it would have sent.
 */
export const CHANNELS: Record<string, ChannelDefinition> = {
  log: logChannel,
  email: emailChannel
}

export const CHANNEL_NAMES = Object.keys(CHANNELS)

/**
 * The channel a rule asked for, or the log when it cannot run here.
 *
 * Falling back rather than failing keeps a missing delivery service from
 * stopping the rest of a sync; the delivery is recorded as skipped, so the gap
 * is visible instead of silent.
 */
export function resolveChannel (
  requested: string,
  config: ChannelConfig
): { channel: ChannelDefinition; usable: boolean } {
  const channel = CHANNELS[requested] ?? CHANNELS.log

  return {
    channel: channel.isConfigured(config) ? channel : CHANNELS.log,
    usable: channel.isConfigured(config)
  }
}

/**
 * What this deployment was given for sending mail.
 *
 * In one place because it was in four, and a fifth setting — a reply-to
 * address, a sending domain — would have had to be remembered in all of them.
 */
export function mailConfig (fastify: FastifyInstance): ChannelConfig {
  return {
    transport: fastify.config.MAIL_TRANSPORT as MailTransport,
    mailFrom: fastify.config.MAIL_FROM,
    resendApiKey: fastify.config.RESEND_API_KEY,
    smtpHost: fastify.config.SMTP_HOST,
    smtpPort: fastify.config.SMTP_PORT,
    smtpUser: fastify.config.SMTP_USER,
    smtpPassword: fastify.config.SMTP_PASSWORD
  }
}

export { MAIL_TRANSPORTS } from './types'
export type { ChannelConfig, ChannelDefinition, ChannelMessage, MailTransport } from './types'
