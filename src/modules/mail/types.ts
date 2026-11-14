/**
 * How a notification reaches a person.
 *
 * The same registry shape as the source adapters and the model providers: one
 * file per channel, one entry in the registry. Slack or Teams later means a
 * file, not a change to the dispatcher.
 */
export interface ChannelMessage {
  to: string[];
  subject: string;
  /** Plain text, always. Some clients show nothing else. */
  text: string;
  /** Optional richer version. */
  html?: string;
}

export interface ChannelDefinition {
  name: string;
  label: string;
  /** Whether this installation has what the channel needs to run. */
  isConfigured(config: ChannelConfig): boolean;
  send(message: ChannelMessage, config: ChannelConfig): Promise<void>;
}

/** How this deployment gets a message out. */
export const MAIL_TRANSPORTS = ['resend', 'smtp'] as const
export type MailTransport = typeof MAIL_TRANSPORTS[number]

/**
 * What the deployment has been given, read once at boot.
 *
 * Two ways to send and one channel. The transport is an operator's decision —
 * a customer running this on their own hardware may not let mail leave for a
 * cloud service at all, and has a relay of their own — while an alert
 * rule says only `email` and knows nothing about how it travels.
 */
export interface ChannelConfig {
  transport?: MailTransport;
  mailFrom?: string;

  /** Resend. */
  resendApiKey?: string;

  /** SMTP. */
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPassword?: string;
}

/** One way of getting a message out, chosen by the deployment. */
export interface MailTransportDefinition {
  isConfigured(config: ChannelConfig): boolean;
  send(message: ChannelMessage, config: ChannelConfig): Promise<void>;
}
