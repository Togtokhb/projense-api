import fp from 'fastify-plugin'
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { Types } from 'mongoose'
import { AuditDetail, AuditSink, recordAudit } from '../modules/audit/audit.service'
import { changeBetween } from '../modules/audit/audit-change'
import { AuditActor } from '../modules/audit/audit.model'

/**
 * Records what people do, from one place.
 *
 * A hook rather than a call in every service. There are thirty-nine endpoints
 * that change something, and a rule that depends on thirty-nine authors
 * remembering is a rule that will be broken — this codebase has had the same
 * omission appear three times in a single pattern. The hook cannot be
 * forgotten, and a new endpoint is covered the day it is written.
 *
 * What the hook cannot know, the route hands it through `request.audit()`: who
 * signed in on a request that had nobody signed in yet, and what a value was
 * before it was overwritten. By then the hook has already run too late to see
 * the old value, which is why it is collected on the way in rather than read
 * on the way out.
 */
export default fp(async (fastify) => {
  /**
   * Requests whose entry has not been written yet.
   *
   * The insert outlives the request that caused it, because `onResponse` runs
   * after the reply has gone. Two things need to know: shutdown, which would
   * otherwise close the connection underneath a record of something that
   * really happened, and tests, which would otherwise read the log before it
   * was written and pass or fail on timing.
   */
  const pending = new Set<Promise<unknown>>()
  fastify.decorate('auditSettled', async () => { await Promise.allSettled(pending) })
  fastify.addHook('onClose', async () => { await Promise.allSettled(pending) })

  fastify.decorateRequest('auditDetail', null)
  fastify.decorateRequest('auditBefore', null)
  fastify.decorateRequest('auditDone', null as unknown as () => void)
  fastify.decorateRequest('audit', null as unknown as AuditSink)

  // Bound per request rather than shared on the prototype, because services
  // take it as a plain function — `login(fastify, body, request.audit)` — and a
  // method that depended on its receiver would lose it on the way.
  fastify.addHook('onRequest', async (request) => {
    request.auditDetail = {}
    request.audit = (detail) => { Object.assign(request.auditDetail ?? {}, detail) }

    // Counted from here, not from the write. `onResponse` runs after the reply
    // has gone, so anybody waiting at the moment a request finishes would find
    // nothing in flight and conclude the log was up to date — while the entry
    // for that very request had not been started yet.
    let done = () => {}
    const settled = new Promise<void>((resolve) => { done = resolve })
    request.auditDone = done
    pending.add(settled)
    settled.finally(() => pending.delete(settled))
  })

  /**
   * Endpoints that change something and have no audit action named in their
   * `config`.
   *
   * Collected as the routes register, because the question is about what the
   * application actually serves. A new endpoint lands here the moment it is
   * written; a test asserts the list is empty, so adding one without a name
   * breaks the build instead of quietly leaving an action nobody can see.
   */
  const unnamed: string[] = []
  fastify.decorate('auditUnnamedRoutes', unnamed)

  fastify.addHook('onRoute', (route) => {
    if ((route.config as { audit?: AuditAction | false } | undefined)?.audit !== undefined) return

    const methods = Array.isArray(route.method) ? route.method : [route.method]

    for (const method of methods) {
      // HEAD is generated from GET and serves no body; neither changes state.
      // A GET that does change something — a link in an email — names its
      // action anyway, and is caught above.
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') continue
      unnamed.push(`${method} ${route.url}`)
    }
  })

  fastify.addHook('onReady', async () => {
    if (unnamed.length > 0) {
      fastify.log.error({ routes: unnamed }, 'endpoints change state with no audit action')
    }
  })

  /**
   * The record as it stood before the request touched it.
   *
   * Read here because by the time the entry is written the old values are
   * gone. Only for the methods that mean "change this record" — a POST like
   * `/users/:id/disable` says what it did in its own name, and diffing a
   * `/sync` would fill the log with the machine's own bookkeeping.
   *
   * Doing this in the hook rather than in each service keeps every service
   * unaware that there is a log at all. The cost is one read per edit, on
   * actions a person performs a handful of times a day.
   */
  fastify.addHook('preHandler', async (request: FastifyRequest) => {
    request.auditBefore = await snapshot(fastify, request)
  })

  /**
   * The name of the thing acted on, taken from the reply.
   *
   * Almost every endpoint answers with the record it just wrote, and that
   * record carries the two things an entry needs: which one, and what it is
   * called. Reading them here means no route has to remember to say so — the
   * alternative was a line in thirty-seven places, and the ones that were
   * forgotten would be invisible rather than wrong.
   *
   * It also fills in the identifier a creation has no way to name: there is no
   * `:id` in the path of a POST that makes something.
   *
   * A route that says otherwise through `request.audit` wins; this only fills
   * what nobody filled in.
   */
  fastify.addHook('onSend', async (request: FastifyRequest, _reply: FastifyReply, payload) => {
    if (!auditedRoute(request)) return payload
    if (typeof payload !== 'string' || !payload.startsWith('{')) return payload

    try {
      const body = JSON.parse(payload) as { id?: unknown; name?: unknown }

      if (typeof body.id === 'string' && Types.ObjectId.isValid(body.id)) {
        request.auditDetail = {
          ...request.auditDetail,
          resource: { id: new Types.ObjectId(body.id), ...request.auditDetail?.resource }
        }
      }
      if (typeof body.name === 'string') {
        request.auditDetail = {
          ...request.auditDetail,
          resource: { ...request.auditDetail?.resource, name: request.auditDetail?.resource?.name ?? body.name }
        }
      }
    } catch {
      // A reply this cannot read is a reply with nothing to take from it. The
      // entry is still written, with less in it, and the response is untouched.
    }

    return payload
  })

  fastify.addHook('onResponse', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await record(fastify, request, reply)
    } finally {
      // Released whatever happened, including on the paths that write nothing.
      // A waiter left holding a promise that never settles is worse than a
      // missing entry: it hangs shutdown.
      request.auditDone?.()
    }
  })

  async function record (fastify: FastifyInstance, request: FastifyRequest, reply: FastifyReply) {
    const entry = auditActionOf(request)
    if (!entry) return

    const detail = request.auditDetail ?? {}

    // Only when the request succeeded. A refusal changed nothing, and a diff
    // of a record against itself would say so in a dozen empty words.
    const change = detail.change ?? (reply.statusCode < 400
      ? changeBetween(request.auditBefore, await snapshot(fastify, request))
      : undefined)

    // An organization has to be known for the entry to be reachable: every
    // index and every query starts there. A sign-in that failed belongs to
    // nobody, so there is nothing to attach a record to and none is written —
    // the gap is real, and closing it means looking the address up, which
    // would turn the log into a way to ask whether an account exists.
    const orgId = detail.orgId ?? (request.user?.orgId ? new Types.ObjectId(request.user.orgId) : undefined)
    if (!orgId) return

    const write = recordAudit(fastify, {
      orgId,
      at: new Date(),
      actor: detail.actor ?? actorFromRequest(request),
      action: detail.action ?? entry.action,
      resource: {
        type: entry.resource,
        id: detail.resource?.id ?? idFromParams(request),
        name: detail.resource?.name
      },
      request: {
        method: request.method,
        route: request.routeOptions.url ?? request.url,
        statusCode: reply.statusCode,
        ip: request.ip,
        userAgent: request.headers['user-agent']
      },
      change,
      context: detail.context
    })

    await write
  }
}, { name: 'audit', dependencies: ['models', 'auth'] })

/**
 * Which collection each kind of record lives in.
 *
 * The one piece of wiring a generic diff needs: a path says `project`, and
 * something has to know where to look. Six entries, and a kind missing from
 * here loses its diff rather than breaking.
 */
const MODELS: Record<string, keyof FastifyInstance['models']> = {
  project: 'Project',
  user: 'User',
  integration: 'Integration',
  llm: 'Llm',
  alert_rule: 'AlertRule',
  recipient: 'Recipient'
}

const EDITING_METHODS = new Set(['PATCH', 'PUT', 'DELETE'])

/** The stored record this request names, as plain fields, or nothing. */
async function snapshot (
  fastify: FastifyInstance,
  request: FastifyRequest
): Promise<Record<string, unknown> | null> {
  if (!EDITING_METHODS.has(request.method)) return null

  const entry = auditActionOf(request)
  const model = entry && MODELS[entry.resource]
  if (!model) return null

  const id = idFromParams(request)
  const orgId = request.user?.orgId
  if (!id || !orgId) return null

  // Cast because the union of every model's `findOne` has no shared signature.
  // The result is read as plain fields and never as one model or another.
  const collection = fastify.models[model] as unknown as {
    findOne(filter: Record<string, unknown>): { lean(): Promise<Record<string, unknown> | null> };
  }

  return await collection.findOne({ _id: id, orgId: new Types.ObjectId(orgId) }).lean() ?? null
}

/** Whether this request is one the log has a name for. */
function auditedRoute (request: FastifyRequest): boolean {
  return auditActionOf(request) !== undefined
}

/** The action the route names in its `config`, if it changes anything. */
function auditActionOf (request: FastifyRequest): AuditAction | undefined {
  return (request.routeOptions?.config as { audit?: AuditAction | false } | undefined)?.audit || undefined
}

/** The signed-in caller, or nobody — a failed sign-in proves no identity. */
function actorFromRequest (request: FastifyRequest): AuditActor {
  if (!request.user?.sub) return { kind: 'anonymous' }

  return {
    kind: 'user',
    userId: new Types.ObjectId(request.user.sub),
    email: request.user.email,
    role: request.user.role
  }
}

/**
 * The thing acted on, when it is named in the path.
 *
 * Only `:id` — a token in the path identifies the caller's permission to act,
 * not the record, and storing one would put a working credential in a log that
 * administrators can read.
 */
function idFromParams (request: FastifyRequest): Types.ObjectId | undefined {
  const id = (request.params as { id?: string } | undefined)?.id
  return id && Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : undefined
}

/**
 * What a route that changes something is called in the log, and what it acts
 * on. Named on the route itself, in its `config`, so the path is written once.
 *
 * Names are the product's, not HTTP's. `PATCH /api/users/:id` says nothing a
 * reader can weigh; `user.updated` does, and the service layer narrows it to
 * `user.role_changed` when that is what happened.
 */
export interface AuditAction {
  action: string;
  resource: string;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /** `false` for a route whose method says it writes when it only reads. */
    audit?: AuditAction | false;
  }

  interface FastifyInstance {
    auditUnnamedRoutes: string[];
    auditSettled(): Promise<void>;
  }

  interface FastifyRequest {
    auditDetail: AuditDetail | null;
    auditBefore: Record<string, unknown> | null;
    auditDone: () => void;
    audit: AuditSink;
  }
}
