import { FastifyBaseLogger } from 'fastify'
import { Connection, Types } from 'mongoose'
import { ZodRawShape } from 'zod'
import { MetricKey } from '../modules/metrics/metric-catalog'
import { ProviderCatalog } from './catalog.types'

/**
 * The contract between the core and a provider, and nothing else.
 *
 * What a provider's records look like — tasks and phases, issues and sprints,
 * merge requests — is that provider's own business and lives in its directory.
 * The core connects, schedules and records runs; the provider fetches, stores
 * and, later, measures.
 */

/**
 * What kind of system a provider is. A project connects at most one of each:
 * one place its work is planned, one place its code lives.
 */
export const PROVIDER_ROLES = ['tasks', 'code'] as const
export type ProviderRole = typeof PROVIDER_ROLES[number]

/**
 * A record as the provider returned it, addressed by two identifiers because
 * providers generally have both: a stable id, and a key used in URLs — a wbs
 * number in AllCall, `PROJ-123` in Jira, an issue number in GitHub.
 *
 * The one shape the core sees, because it keeps every payload exactly as it
 * arrived, whoever sent it.
 */
export interface ProviderRecord {
  /** Stable identity, used for matching across syncs. */
  externalId: string;
  /** Addressable key, used to request the detail of this record. */
  externalKey: string;
  raw: Record<string, unknown>;
}

export interface CachedToken {
  token: string;
  expiresAt: Date;
}

export class ProviderError extends Error {
  /** `code` is the provider's own, where it names one; see its error module. */
  constructor (
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
    readonly code?: string
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

/** What the core needs of any client: proof that the connection works. */
export interface ProviderClient {
  /** Verifies credentials without fetching data. */
  testConnection(): Promise<void>;
}

/** The connection a provider's records belong to. */
export interface IntegrationScope {
  orgId: Types.ObjectId;
  projectId: Types.ObjectId;
  integrationId: Types.ObjectId;
}

type Note = { scope: string; message: string }

export interface SyncContext<C extends ProviderClient> extends IntegrationScope {
  client: C;
  syncRunId: Types.ObjectId;
  /**
   * Keeps the payloads exactly as they arrived. Never throws: a failure to
   * buffer them is the core's to record, and the sync carries on without.
   */
  storeRaw(records: ProviderRecord[]): Promise<void>;
}

export interface SyncOutcome {
  /** Provider-specific, e.g. `{ tasks: 24, actions: 8 }`; shown as they are. */
  counts: Record<string, number>;
  warnings: Note[];
  /** A step that failed without failing the whole run. */
  errors: Note[];
}

/** One figure, under a key from the metric catalogue. */
export interface Measurement {
  key: MetricKey;
  value: number;
  sampleSize?: number;
}

export interface MeasureInput extends IntegrationScope {
  at: Date;
  /** The local day being measured; what happened "today" happened in here. */
  period: { start: Date; end: Date };
  /**
   * The local week after the one the measured day falls in: Monday to Sunday,
   * which is the week a reader of Monday's report is living through.
   *
   * Worked out here rather than by each provider, so none of them does local
   * week arithmetic of its own and quietly disagrees with the report.
   */
  nextWeek: { start: Date; end: Date };
  /**
   * The project's own dates, for a provider whose records carry no schedule
   * of their own and has nothing else to say how far along it ought to be.
   */
  project: { startDate?: Date; targetDate?: Date };
}

/**
 * What a provider has to say about one piece of work that its status does not:
 * that it is waiting on somebody other than whoever is doing it. The wording
 * is the provider's own; the core prints it and knows nothing of what it means.
 */
export interface TaskNote {
  label: { mn: string; en: string };
  /** Since when, where the provider knows. */
  since?: Date;
}

/**
 * A provider bound to a database: everything it does with its own records.
 *
 * Its collections are reached only through here, so the core never needs to
 * know what they are called or what is in them.
 */
export interface ProviderRuntime<C extends ProviderClient = ProviderClient> {
  ensureIndexes(): Promise<void>;
  /**
   * Fetches and stores what the provider has. Throws when nothing could be
   * fetched; a step failing after that is reported in the outcome instead.
   */
  sync(context: SyncContext<C>): Promise<SyncOutcome>;
  /**
   * Marks everything the connection collected as no longer arriving, and says
   * how much of each kind there was.
   */
  disconnect(scope: Omit<IntegrationScope, 'projectId'>, at: Date): Promise<Record<string, number>>;
  /**
   * The day's figures, from what this connection has stored: every metric its
   * role requires, and whichever of its `extraMetrics` there is something to
   * say about. Nothing else — a metric it has no concept for is left out
   * rather than reported as zero.
   */
  measure(input: MeasureInput): Promise<Measurement[]>;
  /**
   * Notes on the tasks named, keyed by task id, for those it has one for.
   * Left out by a provider with nothing of the kind to say.
   */
  annotateTasks?(scope: IntegrationScope, taskIds: Types.ObjectId[]): Promise<Map<string, TaskNote>>;
  /** What is held for a project, described for a person, e.g. `3 task(s)`. */
  countCollected(scope: { orgId: Types.ObjectId; projectId: Types.ObjectId }): Promise<string[]>;
  /** The agent's tools over this provider's records. */
  mcpTools: ProviderTool[];
}

/** Where a provider's tool runs: one connection, fixed when the server is built. */
export interface ProviderToolContext {
  scope: IntegrationScope & { projectName: string };
  timeZone: string;
}

/**
 * A read-only tool for the agent, answering from the provider's own records.
 *
 * Like the core's tools it takes no organization, project or connection: the
 * scope is fixed when the server is built, so there is no argument through
 * which to ask about anybody else's.
 */
export interface ProviderTool {
  name: string;
  title: string;
  description: string;
  inputShape: ZodRawShape;
  /**
   * When the agent should reach for it, as a line of its instructions. Kept
   * with the tool so a project without it is not told to call it.
   */
  promptHint?: string;
  /**
   * Offered to the summary agent as well as to a person's own client, and off
   * unless a tool asks for it. A tool added for somebody's weekly report once
   * reached the summary agent without anybody deciding it should.
   */
  forSummary?: boolean;
  run(context: ProviderToolContext, args: Record<string, unknown>): Promise<unknown>;
}

/**
 * What a provider logs through: warnings and errors, and nothing else. A
 * provider has no business writing the application's narrative, and the
 * narrow type is what says so.
 */
export type ProviderLog = Pick<FastifyBaseLogger, 'warn' | 'error'>

export interface RuntimeDependencies {
  db: Connection;
  log: ProviderLog;
}

/**
 * What a provider needs in order to be connected.
 *
 * Configuration and credentials differ by provider — one wants a base URL with
 * a username and password, Jira wants a site plus an API token, an OAuth
 * provider wants a client and a refresh token — so both are stored as opaque
 * objects and validated by the provider itself.
 */
export interface ProviderDefinition<C extends ProviderClient = ProviderClient> {
  /** Human-readable label for the connection form. */
  label: string;
  role: ProviderRole;
  /**
   * The metrics this provider measures on top of the ones every provider of
   * its role must, because only it has the concept behind them — an approval
   * step, say — with their rules, trends and report lines.
   *
   * Declared rather than inferred from what a run happens to return, so a
   * metric that is absent can be told apart: not declared means it does not
   * apply to this project, declared means it should have been measured.
   */
  catalog: ProviderCatalog;
  /**
   * Throws when the configuration is unusable; returns the stored shape.
   *
   * `allowedHosts` carries the operator's list of permitted internal
   * addresses, because whether a private address is acceptable is a decision
   * for the deployment rather than for the provider.
   */
  validateConfig(
    config: Record<string, unknown>,
    allowedHosts?: string[]
  ): Promise<Record<string, unknown>> | Record<string, unknown>;
  validateCredentials(credentials: Record<string, unknown>): Record<string, unknown>;
  /** The value shown instead of the credentials, e.g. a masked username. */
  describeCredentials(credentials: Record<string, unknown>): string;
  createClient(options: {
    config: Record<string, unknown>;
    credentials: Record<string, unknown>;
    cachedToken?: CachedToken;
    onToken?: (token: CachedToken) => void | Promise<void>;
  }): C;
  createRuntime(dependencies: RuntimeDependencies): ProviderRuntime<C>;
}

export class ProviderConfigError extends Error {}

/** Validation helpers shared by provider definitions. */
export function requireString (
  source: Record<string, unknown>,
  field: string,
  max = 500
): string {
  const value = source[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ProviderConfigError(`${field} is required`)
  }
  if (value.length > max) {
    throw new ProviderConfigError(`${field} is too long`)
  }
  return value.trim()
}

/** Shows enough of a value to recognise it without revealing it. */
export function maskValue (value: string): string {
  if (value.length <= 4) return '*'.repeat(value.length)
  return value.slice(0, 4) + '*'.repeat(value.length - 4)
}
