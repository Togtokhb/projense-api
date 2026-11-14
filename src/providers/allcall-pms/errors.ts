import { ProviderError } from '../types'

/**
 * The error codes AllCall PMS documents, and what each one means for us.
 *
 * The provider's own `message` is deliberately not carried into ours: it is
 * English, outside our control, and ends up in an e-mail. The code is stable,
 * so the sentence is written here instead.
 */
const WORDING: Record<string, string> = {
  AUTH_NOT_CONFIGURED: 'AllCall has no JWT secret configured, so it cannot issue a token',
  INVALID_CREDENTIALS: 'AllCall rejected the username or password',
  INVALID_TOKEN: 'The access token was rejected as invalid or expired',
  UNAUTHORIZED: 'The request reached AllCall without an access token',
  VALIDATION_ERROR: 'AllCall refused the request: a required field was missing',
  INVALID_JSON: 'AllCall could not read the request body',
  TASK_NOT_FOUND: 'AllCall has no task under that key'
}

/**
 * Codes that mean the same thing however long we wait.
 *
 * Only `AUTH_NOT_CONFIGURED` changes anything: it arrives as 503, which the
 * status rule alone would treat as a passing fault and retry three times. It
 * is a setting nobody has filled in at the other end.
 */
const PERMANENT = new Set(['AUTH_NOT_CONFIGURED'])

/** The most a body is read before it is given up on; an error is not a payload. */
const MAX_BODY_BYTES = 4096

/**
 * The provider's error, as far as it can be trusted.
 *
 * Never throws: a proxy's HTML page, an empty body or a truncated stream are
 * all ordinary ways for this to arrive, and none of them should replace the
 * status we already know.
 */
export async function readErrorCode (response: Response): Promise<string | undefined> {
  try {
    const text = (await response.text()).slice(0, MAX_BODY_BYTES)
    const code = (JSON.parse(text) as { error?: { code?: unknown } })?.error?.code

    return typeof code === 'string' && code !== '' ? code : undefined
  } catch {
    return undefined
  }
}

/** The failure as a person should read it, with how long it is worth waiting. */
export function providerError (status: number, code: string | undefined): ProviderError {
  // 4xx means the request itself is wrong; only 5xx and 429 are worth retrying.
  const byStatus = status >= 500 || status === 429
  const retryable = byStatus && !(code !== undefined && PERMANENT.has(code))

  const message = code === undefined
    ? `Provider responded with ${status}`
    : WORDING[code] ?? `Provider responded with ${status} (${code})`

  return new ProviderError(message, retryable, status, code)
}
