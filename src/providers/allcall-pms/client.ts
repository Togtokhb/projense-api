import { CachedToken, ProviderError } from '../types'
import { Client, Plan, FetchedStage, FetchedTask } from './records'
import {
  Credentials,
  RawLoginResponse,
  RawProjectResponse
} from './api.types'
import { flattenProject, nodeExternalId } from './flatten'
import { providerError, readErrorCode } from './errors'

export interface ClientOptions {
  baseUrl: string;
  credentials: Credentials;
  /** Reused across syncs so a valid token is not requested again. */
  cachedToken?: CachedToken;
  /** Called whenever a new token is obtained, so it can be persisted. */
  onToken?: (token: CachedToken) => void | Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RETRIES = 3
/** Refresh slightly early so a token cannot expire mid-request. */
const TOKEN_SKEW_MS = 5 * 60 * 1000

/**
 * The client for AllCall PMS's API.
 *
 * Every URL is built from the configured base: a `download_url` that arrives
 * inside a response points at a different host and is never followed, so a
 * compromised or misconfigured provider cannot redirect these requests
 * elsewhere.
 */
export class ApiClient implements Client {
  private token?: CachedToken

  constructor (private readonly options: ClientOptions) {
    this.token = options.cachedToken
  }

  async testConnection (): Promise<void> {
    await this.login()
  }

  /**
   * One request returns the whole plan: the phases, the work, and the
   * actions on each piece of it.
   *
   * The answer is a tree of stages, groups and nested nodes, and what the rest
   * of this application works on is a list of records. Flattening it happens
   * here so that the sync service never learns that this provider has a shape
   * of its own.
   */
  async fetchPlan (): Promise<Plan> {
    const body = await this.authorizedRequest<RawProjectResponse>('/project-data')

    return { tasks: readTasks(body), stages: readStages(body) }
  }

  private async login (): Promise<CachedToken> {
    const body = await this.request<RawLoginResponse>('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: this.options.credentials.username,
        password: this.options.credentials.password
      })
    })

    if (!body.access_token) {
      throw new ProviderError('Login response did not contain an access token', false)
    }

    const expiresInMs = (body.expires_in ?? 3600) * 1000
    const token: CachedToken = {
      token: body.access_token,
      expiresAt: new Date(Date.now() + expiresInMs)
    }

    this.token = token
    await this.options.onToken?.(token)

    return token
  }

  private async validToken (): Promise<CachedToken> {
    const current = this.token
    if (current && current.expiresAt.getTime() - TOKEN_SKEW_MS > Date.now()) {
      return current
    }
    return this.login()
  }

  /** Performs a request, retrying once with a fresh token if it is rejected. */
  private async authorizedRequest<T> (path: string): Promise<T> {
    const token = await this.validToken()

    try {
      return await this.request<T>(path, { headers: { authorization: `Bearer ${token.token}` } })
    } catch (err) {
      if (!(err instanceof ProviderError) || err.status !== 401) throw err

      const refreshed = await this.login()
      return this.request<T>(path, { headers: { authorization: `Bearer ${refreshed.token}` } })
    }
  }

  private async request<T> (path: string, init: RequestInit = {}): Promise<T> {
    const url = `${this.options.baseUrl.replace(/\/+$/, '')}${path}`
    const maxRetries = this.options.maxRetries ?? DEFAULT_MAX_RETRIES
    let lastError: ProviderError | undefined

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await this.attempt<T>(url, init)
      } catch (err) {
        lastError = err instanceof ProviderError
          ? err
          : new ProviderError((err as Error).message, true)

        if (!lastError.retryable || attempt === maxRetries) throw lastError

        // Exponential backoff: 100ms, 200ms, 400ms...
        await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)))
      }
    }

    throw lastError ?? new ProviderError('Request failed', false)
  }

  private async attempt<T> (url: string, init: RequestInit): Promise<T> {
    const response = await fetch(url, {
      ...init,
      // A redirect is not followed. The address was checked before the request
      // was made; following a `Location` the provider chose would send this
      // request somewhere nobody checked, which is how an address guard is
      // usually got around.
      redirect: 'error',
      signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    })

    if (!response.ok) {
      throw providerError(response.status, await readErrorCode(response))
    }

    return await response.json() as T
  }
}

/** The plan's nodes, lifted out of the tree and addressed individually. */
function readTasks (body: RawProjectResponse): FetchedTask[] {
  return flattenProject(body.data)
    .flatMap((flat) => {
      const externalId = nodeExternalId(flat.node)
      // A node that cannot be addressed cannot be matched against what the
      // last sync stored, so it would arrive as a new record every time.
      if (!externalId) return []

      const actions = Array.isArray(flat.node.actions) ? flat.node.actions : []

      return [{
        externalId,
        // The wbs is how this provider addresses a node.
        externalKey: String(flat.node.wbs ?? ''),
        counts: { actions: actions.length },
        raw: flat as unknown as Record<string, unknown>
      }]
    })
}

/**
 * The weighted phases, kept only where the weight is usable.
 *
 * A phase whose weight is missing or not a number is left out rather than
 * given a weight of its own. Filling one in would put a figure nobody measured
 * into the number that answers "how far along is this project".
 */
/** `2026-08-01` or an ISO timestamp; both parse the same way. */
function toDate (value: string | undefined): Date | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function readStages (body: RawProjectResponse): FetchedStage[] {
  return (body.data?.stages ?? []).flatMap((stage, index) => {
    const externalId = stage.id !== undefined ? String(stage.id) : stage.name
    const weight = stage.weight_percent

    if (!externalId || !stage.name) return []
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) return []

    return [{
      externalId,
      name: stage.name,
      weightPercent: weight,
      order: index,
      startDate: toDate(stage.start_date),
      finishDate: toDate(stage.finish_date)
    }]
  })
}
