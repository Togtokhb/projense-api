import { createServer, Server } from 'node:http'
import { AddressInfo } from 'node:net'

/**
 * A stand-in for AllCall PMS. Tests drive its behaviour — failures,
 * expiring tokens, slow responses — instead of reaching the real provider.
 */
export interface StubOptions {
  username?: string;
  password?: string;
  /** Seconds until the issued token expires. */
  expiresIn?: number;
  /** Fail this many times with 500 before answering normally. */
  failTimes?: number;
  /** Answers every request with a permanent 503, as an unconfigured server does. */
  authNotConfigured?: boolean;
  /** Reject the token on the first authorized request, forcing a re-login. */
  expireTokenOnce?: boolean;
  /**
   * Answer without any actions at all.
   *
   * Not a setting the real provider has: it stands for a payload that simply
   * has no `actions` on its nodes, so the mapping is exercised against one.
   */
  omitActions?: boolean;
  /** Delay every response, to trigger client timeouts. */
  delayMs?: number;
  /**
   * The weighted phases to report. The work sits in the first of them, so any
   * further phase is one with nothing recorded against it.
   *
   * An empty list stands for a provider that weights nothing at all.
   */
  stages?: StubStage[];
  /**
   * The actions to report, by the wbs of the node they belong to. Replaces
   * the default set entirely.
   */
  actions?: Record<string, Record<string, unknown>[]>;
}

export interface StubStage {
  id: number;
  name: string;
  weight_percent?: number;
  start_date?: string;
  finish_date?: string;
  /**
   * The work recorded in this phase. When left out, the first phase carries
   * the default plan and every other phase carries nothing.
   *
   * Served as given and nothing more: the mutators (`approve`, `reject`,
   * `setStatus`, `removeTask`, `removeAction`, `duplicateActionId`) and the
   * reported `process_count` only know the default plan, so they do not see
   * or count nodes supplied here.
   */
  nodes?: StubNode[];
}

export interface StubProvider {
  baseUrl: string;
  close(): Promise<void>;
  /** Every request received, including its query string. */
  calls: { path: string; method: string; query: string }[];
  loginCount(): number;
  /** Approves the pending updates on a task, as the real system would. */
  approve(wbs: string): void;
  /** Rejects the pending updates on a task, with a reason. */
  reject(wbs: string, comment: string): void;
  /** Deletes one action from a task. */
  removeAction(wbs: string, actionId: number): void;
  /** Gives a task an action id that another task already uses. */
  duplicateActionId(wbs: string, actionId: number): void;
  /** Changes a task's status, to exercise change detection. */
  setStatus(wbs: string, status: string): void;
  /** Removes a task from the list, to exercise disappearing records. */
  removeTask(wbs: string): void;
  /** Replaces the reported phases, to exercise disappearing ones. */
  setStages(stages: StubStage[]): void;
}

const DEFAULT_STAGES: StubStage[] = [
  { id: 1, name: 'II үе шат', weight_percent: 100 }
]

export interface StubNode {
  id: number;
  parent_id?: number;
  type: 'MODULE' | 'PROCESS';
  wbs: string;
  name: string;
  [key: string]: unknown;
  children?: StubNode[];
}

/**
 * The plan as the provider states it: a heading with a piece of work under it.
 *
 * Two nodes rather than two tasks, because that is the shape the real provider
 * returns and because the heading has to be somewhere for the totals to be
 * checked against it — the provider counts one process here, not two.
 */
const INITIAL_TREE: StubNode[] = [
  {
    id: 1,
    type: 'MODULE',
    wbs: '3',
    name: 'Architecture & Design',
    description: 'Ерөнхий архитектур боловсруулах',
    start_date: '2026-08-05',
    finish_date: '2026-11-01',
    duration_days: 89,
    status: 'COMPLETED',
    planned_status: 'IN_PROGRESS',
    planned_status_date: '2026-10-01',
    deliverable: 'Architecture Package',
    progress_percent: 0,
    pending_updates: 0,
    children: [
      {
        id: 5,
        parent_id: 1,
        type: 'PROCESS',
        wbs: '3.4',
        name: 'Database Architecture',
        description: 'PostgreSQL өгөгдлийн сан',
        start_date: '2026-08-10',
        finish_date: '2026-08-20',
        duration_days: 11,
        status: 'IN_PROGRESS',
        planned_status: 'COMPLETED',
        planned_status_date: '2026-10-01',
        deliverable: 'ERD',
        progress_percent: 0,
        pending_updates: 2
      }
    ]
  }
]

const INITIAL_ACTIONS: Record<string, Record<string, unknown>[]> = {
  3: [],
  3.4: [
    {
      id: 5,
      user_id: 3,
      user_name: 'Батбэх',
      organization: 'ALLCALL',
      type: 'PROGRESS_CHANGED',
      comment: 'ERD боловсруулсан',
      progress_percent: 100,
      created_at: '2026-08-30T13:24:13.509124Z',
      workflow_status: 'PENDING',
      files: [{
        id: 5,
        name: 'db.jpg',
        content_type: 'image/jpeg',
        size_bytes: 170587,
        // Advertised on another host, to prove it is never followed.
        download_url: 'http://evil.example.com/Task/FileDownloadServlet?id=5'
      }]
    },
    {
      id: 4,
      user_id: 3,
      user_name: 'Батбэх',
      organization: 'ALLCALL',
      type: 'PROGRESS_CHANGED',
      comment: 'Field dictionary',
      progress_percent: 100,
      created_at: '2026-08-30T13:23:53.330927Z',
      workflow_status: 'APPROVED',
      reviewed_at: '2026-08-31T09:00:00.000000Z',
      reviewer_name: 'Тогтох',
      review_comment: 'test accept',
      files: []
    }
  ]
}

/** Visits every node in the tree, at any depth. */
function eachNode (nodes: StubNode[], visit: (node: StubNode) => void): void {
  for (const node of nodes) {
    visit(node)
    if (node.children) eachNode(node.children, visit)
  }
}

function findNode (nodes: StubNode[], wbs: string): StubNode | undefined {
  let found: StubNode | undefined
  eachNode(nodes, (node) => { if (node.wbs === wbs) found = node })
  return found
}

/** Removes a node wherever it sits, taking whatever hangs off it. */
function dropNode (nodes: StubNode[], wbs: string): StubNode[] {
  return nodes
    .filter((node) => node.wbs !== wbs)
    .map((node) => node.children
      ? { ...node, children: dropNode(node.children, wbs) }
      : node)
}

/** The error body as the provider's own documentation describes it. */
function fault (code: string, message: string) {
  return { error: { code, message } }
}

export async function startStubProvider (options: StubOptions = {}): Promise<StubProvider> {
  // Each server owns its data so a test can change it between syncs.
  let tree: StubNode[] = JSON.parse(JSON.stringify(INITIAL_TREE))
  let stages: StubStage[] = JSON.parse(JSON.stringify(options.stages ?? DEFAULT_STAGES))
  const actions: Record<string, Record<string, unknown>[]> =
    JSON.parse(JSON.stringify(options.actions ?? INITIAL_ACTIONS))

  const username = options.username ?? 'tester'
  const password = options.password ?? 'secret'
  const calls: { path: string; method: string; query: string }[] = []

  let remainingFailures = options.failTimes ?? 0
  const authFault = options.authNotConfigured === true
  let tokenRejectionsLeft = options.expireTokenOnce ? 1 : 0
  let logins = 0
  // Only tokens this server issued are accepted, as a real one would: a token
  // from somewhere else must not open the door.
  const issued = new Set<string>()

  const server: Server = createServer((req, res) => {
    const [path, query = ''] = (req.url ?? '').split('?')
    calls.push({ path, method: req.method ?? 'GET', query })

    const respond = (status: number, body: unknown) => {
      const send = () => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (options.delayMs) setTimeout(send, options.delayMs)
      else send()
    }

    // A setting nobody filled in at the other end: the same answer every time.
    if (authFault) {
      return respond(503, fault('AUTH_NOT_CONFIGURED', 'JWT secret is not configured'))
    }

    if (remainingFailures > 0) {
      remainingFailures--
      return respond(500, fault('INTERNAL_ERROR', 'temporary failure'))
    }

    if (path.endsWith('/auth/login')) {
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        const body = raw ? JSON.parse(raw) : {}
        if (body.username !== username || body.password !== password) {
          return respond(401, fault('INVALID_CREDENTIALS', 'Username or password is wrong'))
        }
        logins++
        issued.add(`token-${logins}`)
        respond(200, {
          access_token: `token-${logins}`,
          token_type: 'Bearer',
          expires_in: options.expiresIn ?? 28800,
          user: { id: 1, username, full_name: 'Тогтох', organization: 'MOBICOM', role: 'ADMIN' }
        })
      })
      return
    }

    const authorization = req.headers.authorization ?? ''
    if (!authorization.startsWith('Bearer ')) {
      return respond(401, fault('UNAUTHORIZED', 'Bearer token was not sent'))
    }
    if (!issued.has(authorization.slice('Bearer '.length))) {
      return respond(401, fault('INVALID_TOKEN', 'Token is invalid or expired'))
    }
    if (tokenRejectionsLeft > 0) {
      tokenRejectionsLeft--
      return respond(401, fault('INVALID_TOKEN', 'Token is invalid or expired'))
    }

    if (path.endsWith('/project-data')) {
      const withActions = !options.omitActions

      const decorate = (nodes: StubNode[]): Record<string, unknown>[] =>
        nodes.map((node) => {
          const { children, ...rest } = node
          const nodeActions = withActions ? (actions[node.wbs] ?? []) : []

          return {
            ...rest,
            ...(withActions ? { actions: nodeActions } : {}),
            ...(children ? { children: decorate(children) } : {})
          }
        })

      let processCount = 0
      eachNode(tree, (node) => {
        if (node.type === 'PROCESS' && !node.children?.length) processCount++
      })

      return respond(200, {
        user: { id: 1, username, full_name: 'Тогтох', organization: 'MOBICOM', role: 'ADMIN' },
        data: {
          progress_percent: 34,
          stage_count: stages.length,
          process_count: processCount,
          // The work goes in the first phase; the rest are phases with nothing
          // recorded against them.
          stages: stages.map(({ nodes, ...stage }, index) => ({
            ...stage,
            progress_percent: 34,
            weighted_progress: 34,
            process_count: index === 0 ? processCount : 0,
            groups: [{
              id: 7 + index,
              name: index === 0 ? 'Architecture & Technical Design' : `Групп ${index + 1}`,
              progress_percent: 34,
              process_count: index === 0 ? processCount : 0,
              modules: nodes ? decorate(nodes) : index === 0 ? decorate(tree) : []
            }]
          }))
        }
      })
    }

    respond(404, { error: 'unknown path' })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    baseUrl: `http://127.0.0.1:${port}/Task/api/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    calls,
    loginCount: () => logins,

    approve (wbs) {
      const task = findNode(tree, wbs)
      for (const action of actions[wbs] ?? []) {
        if (action.workflow_status !== 'PENDING') continue
        action.workflow_status = 'APPROVED'
        action.reviewed_at = '2026-08-31T09:00:00.000000Z'
        action.reviewer_name = 'Тогтох'
        action.review_comment = 'test accept'
        // Approval is what moves the task's own figure, as in the real system.
        if (task) task.progress_percent = action.progress_percent
      }
      if (task) task.pending_updates = 0
    },

    reject (wbs, comment) {
      const task = findNode(tree, wbs)
      for (const action of actions[wbs] ?? []) {
        if (action.workflow_status !== 'PENDING') continue
        action.workflow_status = 'REJECTED'
        action.reviewed_at = '2026-08-31T11:00:00.000000Z'
        action.reviewer_name = 'Тогтох'
        action.review_comment = comment
      }
      if (task) task.pending_updates = 0
    },

    removeAction (wbs, actionId) {
      actions[wbs] = (actions[wbs] ?? []).filter((action) => action.id !== actionId)
      const task = findNode(tree, wbs)
      if (task) {
        task.pending_updates = (actions[wbs] ?? [])
          .filter((action) => action.workflow_status === 'PENDING').length
      }
    },

    /** Gives a task an action numbered the same as another task's. */
    duplicateActionId (wbs, actionId) {
      actions[wbs] = [{
        id: actionId,
        user_name: 'Өөр хүн',
        organization: 'ALLCALL',
        type: 'PROGRESS_CHANGED',
        comment: 'different task, same action id',
        progress_percent: 50,
        created_at: '2026-08-29T10:00:00.000000Z',
        workflow_status: 'PENDING',
        files: []
      }]
      const task = findNode(tree, wbs)
      if (task) task.pending_updates = 1
    },

    setStatus (wbs, status) {
      const task = findNode(tree, wbs)
      if (task) task.status = status
    },

    removeTask (wbs) {
      tree = dropNode(tree, wbs)
    },

    setStages (next) {
      stages = JSON.parse(JSON.stringify(next))
    }
  }
}
