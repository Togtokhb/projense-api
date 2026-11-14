import { MailTransportDefinition } from './types'

/**
 * Sends through an ordinary mail server.
 *
 * The transport a deployment on somebody else's premises usually wants: a
 * customer with their own relay may not allow mail to leave for a cloud
 * service at all, and would rather it went out the way the rest of their post
 * does — from their domain, through their logs, under their retention rules.
 *
 * Also what makes the invitation and password flows usable on a developer's
 * machine, where no domain has been verified anywhere.
 */
const smtpTransport: MailTransportDefinition = {
  isConfigured (config) {
    // A server to hand the message to, and a name to send it under. Nothing
    // else is required: relays that accept mail without credentials are
    // ordinary — a company's own internal one, and the catcher a developer
    // runs on their laptop.
    if (!config.smtpHost?.trim() || !config.mailFrom?.trim()) return false

    // Half of a credential is not an anonymous relay, it is somebody who
    // started filling the form in and stopped. Caught while the settings are
    // being written rather than when a report is due.
    const user = config.smtpUser?.trim()
    const password = config.smtpPassword?.trim()
    if (Boolean(user) !== Boolean(password)) return false

    return true
  },

  async send (message, config) {
    // Imported here so a deployment that sends over HTTP never loads it.
    const nodemailer = await import('nodemailer')

    const port = config.smtpPort ?? 587

    const sender = nodemailer.createTransport({
      host: config.smtpHost,
      port,
      // 465 is TLS from the first byte; everything else starts in the clear and
      // is upgraded. Getting this the wrong way round is the usual reason a
      // server refuses the connection with nothing useful to say.
      secure: port === 465,
      // Only when there is one. Offering credentials to a server that does
      // not ask for them makes the connection fail on a relay that would have
      // accepted the message.
      auth: config.smtpUser?.trim()
        ? { user: config.smtpUser, pass: config.smtpPassword }
        : undefined,
      // Long enough for a slow relay, short enough that a sync waiting on a
      // report does not sit there for a minute.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000
    })

    try {
      await sender.sendMail({
        from: config.mailFrom,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html
      })
    } finally {
      // The pool holds a socket open, and a command-line invitation would
      // otherwise leave the process running with nothing to do.
      sender.close()
    }
  }
}

export default smtpTransport
