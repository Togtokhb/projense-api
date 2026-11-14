import { MailTransportDefinition } from './types'

/**
 * Sends over Resend's HTTP API.
 *
 * HTTP rather than SMTP, where a deployment can reach it: several hosts block
 * outbound mail ports outright, and a report that cannot leave the machine is
 * worse than one that is a little harder to configure.
 */
const resendTransport: MailTransportDefinition = {
  isConfigured (config) {
    // An empty key is the ordinary state of a deployment that does not send
    // mail, not a misconfiguration.
    return Boolean(config.resendApiKey?.trim() && config.mailFrom?.trim())
  },

  async send (message, config) {
    // Imported here so a deployment that never sends mail does not load it.
    const { Resend } = await import('resend')
    const client = new Resend(config.resendApiKey)

    const { error } = await client.emails.send({
      from: config.mailFrom!,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html
    })

    // The SDK reports failures in the result rather than by throwing, so an
    // unchecked call would look like a message that went out.
    if (error) throw new Error(error.message ?? 'The provider refused the message')
  }
}

export default resendTransport
