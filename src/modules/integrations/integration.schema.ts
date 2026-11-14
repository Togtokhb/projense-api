import { Static, Type } from '@sinclair/typebox'
import { PROVIDERS } from '../../providers/registry'
import { PROVIDER_ROLES } from '../../providers/types'
import { CONNECTION_STATUSES } from './integration.model'
import { SYNC_STATUSES } from './sync/sync-run.model'

const ProviderEnum = Type.Union(PROVIDERS.map((provider) => Type.Literal(provider)))
const StatusEnum = Type.Union(CONNECTION_STATUSES.map((status) => Type.Literal(status)))

/**
 * `config` and `credentials` are provider-specific objects; each provider's
 * definition validates its own shape, so adding a provider does not change
 * this schema.
 */
const ProviderObject = Type.Object({}, { additionalProperties: true })

export const CreateIntegrationBody = Type.Object({
  projectId: Type.String(),
  provider: ProviderEnum,
  name: Type.String({ minLength: 2, maxLength: 120 }),
  config: ProviderObject,
  credentials: ProviderObject
}, { additionalProperties: false })
export type CreateIntegrationBody = Static<typeof CreateIntegrationBody>

export const UpdateIntegrationBody = Type.Object({
  name: Type.Optional(Type.String({ minLength: 2, maxLength: 120 })),
  config: Type.Optional(ProviderObject),
  credentials: Type.Optional(ProviderObject),
  status: Type.Optional(Type.Union([Type.Literal('connected'), Type.Literal('disabled')]))
}, { additionalProperties: false })
export type UpdateIntegrationBody = Static<typeof UpdateIntegrationBody>

/**
 * The response never contains credentials: the username is masked and the
 * password and cached token have no representation here at all.
 */
export const ScheduleBody = Type.Object({
  enabled: Type.Boolean(),
  hourLocal: Type.Integer({ minimum: 0, maximum: 23 }),
  minuteLocal: Type.Integer({ minimum: 0, maximum: 59 })
}, { additionalProperties: false })
export type ScheduleBody = Static<typeof ScheduleBody>

/** What the scheduler will do next, and what it did last. */
export const ScheduleResponse = Type.Object({
  enabled: Type.Boolean(),
  hourLocal: Type.Integer(),
  minuteLocal: Type.Integer(),
  timeZone: Type.String(),
  lastRunLocalDate: Type.Union([Type.String(), Type.Null()]),
  lastRunAt: Type.Union([Type.String(), Type.Null()]),
  attemptsToday: Type.Integer(),
  nextAttemptAt: Type.Union([Type.String(), Type.Null()])
})

export const IntegrationResponse = Type.Object({
  id: Type.String(),
  projectId: Type.String(),
  provider: ProviderEnum,
  role: Type.Union(PROVIDER_ROLES.map((role) => Type.Literal(role))),
  name: Type.String(),
  config: ProviderObject,
  credentialHint: Type.String(),
  status: StatusEnum,
  lastSyncAt: Type.Union([Type.String(), Type.Null()]),
  lastSuccessfulSyncAt: Type.Union([Type.String(), Type.Null()]),
  /** Whether this connection has gone too long without a successful sync. */
  stale: Type.Boolean(),
  lastError: Type.Union([
    Type.Object({ message: Type.String(), at: Type.String() }),
    Type.Null()
  ]),
  stats: Type.Object({}, { additionalProperties: Type.Integer() }),
  schedule: ScheduleResponse,
  syncing: Type.Boolean(),
  createdAt: Type.String(),
  updatedAt: Type.String()
})

export const IntegrationListResponse = Type.Object({
  items: Type.Array(IntegrationResponse),
  total: Type.Integer()
})

export const SyncRunResponse = Type.Object({
  id: Type.String(),
  trigger: Type.Union([Type.Literal('manual'), Type.Literal('scheduled')]),
  status: Type.Union(SYNC_STATUSES.map((status) => Type.Literal(status))),
  startedAt: Type.String(),
  finishedAt: Type.Union([Type.String(), Type.Null()]),
  durationMs: Type.Union([Type.Integer(), Type.Null()]),
  counts: Type.Object({}, { additionalProperties: Type.Integer() }),
  errors: Type.Array(Type.Object({ scope: Type.String(), message: Type.String() })),
  warnings: Type.Array(Type.Object({ scope: Type.String(), message: Type.String() }))
})

export const SyncRunListResponse = Type.Object({
  items: Type.Array(SyncRunResponse),
  /** Everything this connection has run, not the size of this page. */
  total: Type.Integer(),
  limit: Type.Integer(),
  offset: Type.Integer()
})

export const ListSyncRunsQuery = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 20 })),
  offset: Type.Optional(Type.Integer({ minimum: 0, default: 0 }))
}, { additionalProperties: false })
export type ListSyncRunsQuery = Static<typeof ListSyncRunsQuery>

export const SyncResultResponse = Type.Object({
  runId: Type.String(),
  status: Type.Union(SYNC_STATUSES.map((status) => Type.Literal(status))),
  counts: Type.Object({}, { additionalProperties: Type.Integer() }),
  errors: Type.Array(Type.Object({ scope: Type.String(), message: Type.String() })),
  warnings: Type.Array(Type.Object({ scope: Type.String(), message: Type.String() }))
})

export const TestResultResponse = Type.Object({
  ok: Type.Boolean(),
  message: Type.String()
})

export const IntegrationParams = Type.Object({ id: Type.String() })
export type IntegrationParams = Static<typeof IntegrationParams>

export const DeleteIntegrationResponse = Type.Object({
  deleted: Type.Boolean(),
  rawEventsRemoved: Type.Integer(),
  /** Collected records are kept as history, marked as no longer arriving. */
  tasksMarkedMissing: Type.Integer(),
  actionsMarkedMissing: Type.Integer()
})
