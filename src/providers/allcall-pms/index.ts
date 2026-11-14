import { ProviderDefinition, ProviderConfigError, maskValue, requireString } from '../types'
import { UrlNotAllowedError, assertUrlAllowed } from '../../shared/url-guard'
import { ApiClient } from './client'
import { Client } from './records'
import { createRuntime } from './runtime'
import catalog from './catalog'

/**
 * A task-tracking API reached with a base URL and a username and password,
 * returning a bearer token that is valid for a fixed period.
 */
const PMS: ProviderDefinition<Client> = {
  label: 'AllCall PMS',
  role: 'tasks',
  catalog,

  async validateConfig (config, allowedHosts) {
    const baseUrl = requireString(config, 'baseUrl')

    // Checked before anything is stored: the address decides where this
    // deployment will make requests, and an internal one is only acceptable
    // when the operator has said so.
    try {
      await assertUrlAllowed(baseUrl, { allowedHosts })
    } catch (err) {
      if (err instanceof UrlNotAllowedError) throw new ProviderConfigError(err.message)
      throw err
    }

    return { baseUrl }
  },

  validateCredentials (credentials) {
    return {
      username: requireString(credentials, 'username', 200),
      password: requireString(credentials, 'password', 200)
    }
  },

  describeCredentials (credentials) {
    return maskValue(String(credentials.username ?? ''))
  },

  createRuntime,

  createClient ({ config, credentials, cachedToken, onToken }) {
    return new ApiClient({
      baseUrl: String(config.baseUrl),
      credentials: {
        username: String(credentials.username),
        password: String(credentials.password)
      },
      cachedToken,
      onToken
    })
  }
}

export default PMS
