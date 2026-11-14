import { ChannelDefinition } from './types'

/**
 * Writes the message where a developer can read it, and sends nothing.
 *
 * This is what runs when no delivery service is configured, and in tests. The
 * alternative — silently doing nothing — would make a broken configuration look
 * like a quiet week.
 */
const logChannel: ChannelDefinition = {
  name: 'log',
  label: 'Log only',

  isConfigured () {
    return true
  },

  async send (message) {
    console.info('[alert]', JSON.stringify({
      to: message.to,
      subject: message.subject,
      text: message.text
    }))
  }
}

export default logChannel
