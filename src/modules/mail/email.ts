import resendTransport from './resend'
import smtpTransport from './smtp'
import {
  ChannelDefinition,
  ChannelConfig,
  MailTransport,
  MailTransportDefinition
} from './types'

const TRANSPORTS: Record<MailTransport, MailTransportDefinition> = {
  resend: resendTransport,
  smtp: smtpTransport
}

/**
 * The transport this deployment was told to use.
 *
 * Named rather than inferred from whichever credentials happen to be filled
 * in: an operator who has left an old Resend key beside a new SMTP password
 * should be able to read which one is in use, not work it out.
 */
function transportFor (config: ChannelConfig): MailTransportDefinition {
  return TRANSPORTS[config.transport ?? 'resend'] ?? TRANSPORTS.resend
}

/**
 * Email, however this deployment sends it.
 *
 * One channel with two ways out, rather than two channels. An alert rule
 * names a channel, and whether the message leaves over HTTP or through a relay
 * is an operator's decision that a manager writing a rule has no reason to
 * know about — or to be asked about.
 */
const emailChannel: ChannelDefinition = {
  name: 'email',
  label: 'Email',

  isConfigured (config) {
    return transportFor(config).isConfigured(config)
  },

  async send (message, config) {
    return transportFor(config).send(message, config)
  }
}

export default emailChannel
