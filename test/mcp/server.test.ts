import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { build, resetDatabase, signIn } from '../helper'
import { buildMcpServer } from '../../src/mcp/server'
import { resolveMcpScope } from '../../src/mcp/scope'
import { reportWeeks } from '../../src/shared/time'
import { metricUnit } from '../../src/modules/metrics/metric-catalog'
import { allcall } from '../providers/allcall-pms/models'

const CONNECTION_ID = new Types.ObjectId()

/**
 * Driven over the in-memory transport, which speaks the same protocol an
 * external client would: tool discovery, argument validation and error shape
 * are all exercised, without a child process.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.models.Project.create({
    orgId: admin.organization._id,
    name: '112 System',
    startDate: new Date('2026-08-01T00:00:00Z'),
    targetDate: new Date('2026-10-01T00:00:00Z')
  })

  const scope = {
    orgId: admin.organization._id,
    projectId: project._id,
    projectName: project.name
  }

  // Connected to AllCall, whose own tools then join the core's.
  await app.models.Integration.create({
    _id: CONNECTION_ID,
    orgId: scope.orgId,
    projectId: scope.projectId,
    provider: 'allcall_pms',
    role: 'tasks',
    name: 'PMS',
    config: {},
    credentials: { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' },
    credentialHint: 'x'
  })

  const connect = async () => {
    const server = buildMcpServer(
      await resolveMcpScope(app.models.Integration, project),
      { models: app.models, providers: app.providers, timeZone: 'Asia/Ulaanbaatar' }
    )
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    t.after(async () => {
      await client.close().catch(() => {})
      await server.close().catch(() => {})
    })
    return client
  }

  const callJson = async (client: any, name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    return JSON.parse(result.content[0].text)
  }

  return { app, admin, scope, project, connect, callJson }
}

test('the server advertises its tools with the project they answer for', async (t) => {
  const { connect } = await setup(t)
  const client = await connect()

  const { tools } = await client.listTools()

  assert.deepStrictEqual(tools.map((tool: any) => tool.name).sort(), [
    'compare_periods',
    'get_metric_series',
    'get_project_overview',
    'list_insights',
    'list_pending_approvals'
  ])

  // No tool takes an organization or a project: the scope is fixed when the
  // server is built, so an agent has no parameter through which to ask for
  // somebody else's data.
  for (const tool of tools) {
    const properties = Object.keys((tool.inputSchema as any).properties ?? {})
    assert.ok(!properties.includes('orgId'), `${tool.name} exposes orgId`)
    assert.ok(!properties.includes('projectId'), `${tool.name} exposes projectId`)
    assert.ok(!properties.includes('integrationId'), `${tool.name} exposes integrationId`)
  }

  assert.match(tools[0].description ?? '', /112 System/)
})

test('the overview reports the project, its verdict and how old the data is', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  await app.models.MetricSnapshot.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    metricKey: 'tasks_overdue',
    kind: 'level',
    unit: 'count',
    value: 6,
    dimensionKey: '',
    periodStart: new Date('2026-08-31T16:00:00Z'),
    periodEnd: new Date('2026-09-01T16:00:00Z'),
    computedAt: new Date('2026-09-01T06:00:00Z')
  })

  const client = await connect()
  const overview = await callJson(client, 'get_project_overview')

  assert.strictEqual(overview.name, '112 System')
  // `state`, not `status`: the health block one level down carries that word,
  // and an agent writing from both should not have to work out which is which.
  assert.strictEqual(overview.state, 'planning')
  assert.strictEqual(overview.status, undefined)
  assert.deepStrictEqual(overview.metrics.tasks_overdue, { value: 6, unit: 'count' })
  // A number without its age can be a week old and still read as current.
  assert.strictEqual(overview.asOf, '2026-09-01T06:00:00.000Z')
})

test('a tool cannot reach another organization', async (t) => {
  const { app, connect, callJson } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  const foreignProject = await app.models.Project.create({
    orgId: outsider.organization._id,
    name: 'Beta Secret'
  })
  await app.models.MetricSnapshot.create({
    orgId: outsider.organization._id,
    projectId: foreignProject._id,
    metricKey: 'tasks_total',
    kind: 'level',
    unit: 'count',
    value: 999,
    dimensionKey: '',
    periodStart: new Date('2026-08-31T16:00:00Z'),
    periodEnd: new Date('2026-09-01T16:00:00Z'),
    computedAt: new Date()
  })

  const client = await connect()
  const overview = await callJson(client, 'get_project_overview')

  assert.strictEqual(overview.name, '112 System')
  assert.strictEqual(overview.metrics.tasks_total, undefined)
})

test('pending approvals name who is waiting on what', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // The task is the core's: an update names the work there, and this tool
  // reads the title and the date from it.
  const item = await app.models.Task.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    integrationId: CONNECTION_ID,
    source: { externalId: '5', externalKey: '3.4' },
    type: 'task',
    title: 'Database Architecture',
    status: 'in_progress',
    dueDate: new Date('2026-08-20T00:00:00Z'),
    contentHash: 'h',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  await allcall(app).Action.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    taskId: item._id,
    integrationId: CONNECTION_ID,
    source: { externalId: '5', createdAt: new Date(Date.now() - 76 * 3_600_000) },
    type: 'progress_reported',
    author: { name: 'Батбэх', organization: 'ALLCALL' },
    comment: 'ERD боловсруулсан',
    reportedProgress: 100,
    reviewState: 'pending',
    attachments: [],
    contentHash: 'a',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  const client = await connect()
  const pending = await callJson(client, 'list_pending_approvals')

  assert.strictEqual(pending.items.length, 1)
  const [entry] = pending.items
  assert.strictEqual(entry.task, 'Database Architecture')
  assert.strictEqual(entry.reportedBy, 'Батбэх')
  assert.strictEqual(entry.organization, 'ALLCALL')
  assert.strictEqual(entry.claimsProgress, 100)
  assert.ok(entry.waitingHours >= 75 && entry.waitingHours <= 77)
})

test('an approval whose task belongs elsewhere names nothing', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // The task sits in another project. The action names it, so a lookup
  // that trusted the id alone would hand its title to the model — and the ids
  // come from a query that was scoped two lines earlier, which is a property
  // that disappears the first time somebody moves one of the two.
  const elsewhere = await app.models.Task.create({
    orgId: scope.orgId,
    projectId: new Types.ObjectId(),
    integrationId: CONNECTION_ID,
    source: { externalId: '9', externalKey: '9.1' },
    type: 'task',
    title: 'Өөр төслийн ажил',
    status: 'in_progress',
    contentHash: 'h9',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  await allcall(app).Action.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    taskId: elsewhere._id,
    integrationId: CONNECTION_ID,
    source: { externalId: '9', createdAt: new Date() },
    type: 'progress_reported',
    author: { name: 'Батбэх' },
    reviewState: 'pending',
    attachments: [],
    contentHash: 'b',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  const client = await connect()
  const pending = await callJson(client, 'list_pending_approvals')

  assert.strictEqual(pending.items.length, 1)
  assert.strictEqual(pending.items[0].task, null)
})

/**
 * A local midnight `daysAgo` days before the end of the week the tools read.
 *
 * Counted from that week rather than back from today, because the window is
 * Monday to Sunday now: asked on a Wednesday, "three days ago" is last week,
 * and a fixture laid out from today would drift in and out of the window as
 * the day of the week changed.
 */
function dayInWeek (timeZone: string, daysAgo: number): Date {
  const { reporting } = reportWeeks(new Date(), timeZone, {})
  return new Date(reporting.end.getTime() - daysAgo * 86_400_000)
}

test('comparing periods leaves the change out when there is nothing to compare with', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // Only the reported week has measurements.
  for (let day = 1; day <= 4; day++) {
    await app.models.MetricSnapshot.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      metricKey: 'pending_actions',
      kind: 'level',
      unit: 'count',
      value: day,
      dimensionKey: '',
      periodStart: dayInWeek(app.config.TIMEZONE, day),
      periodEnd: dayInWeek(app.config.TIMEZONE, day - 1),
      computedAt: new Date()
    })
  }

  const client = await connect()
  const comparison = await callJson(client, 'compare_periods', {})

  const entry = comparison.items.find((item: any) => item.metricKey === 'pending_actions')
  // A level, so the figure is where the week left it — yesterday's one, not
  // the 2.5 that averaging the four days would produce.
  assert.strictEqual(entry.current, 1)
  assert.strictEqual(entry.previous, null)
  // A change cannot be stated against nothing, so it is absent rather than zero.
  assert.strictEqual(entry.change, null)
})

test('a level is read where each window ended, a flow as its average', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  const measure = async (metricKey: string, unit: string, kind: string, value: number, daysAgo: number) =>
    app.models.MetricSnapshot.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      metricKey,
      kind,
      unit,
      value,
      dimensionKey: '',
      periodStart: dayInWeek(app.config.TIMEZONE, daysAgo),
      periodEnd: dayInWeek(app.config.TIMEZONE, daysAgo - 1),
      computedAt: new Date()
    })

  // Nothing waiting for most of each week and nine at the end of both: a
  // backlog that has not moved. Averaged, the two windows read 3 against 1.8.
  for (const [daysAgo, value] of [[13, 0], [12, 0], [11, 0], [10, 0], [8, 9]] as const) {
    await measure('pending_actions', 'count', 'level', value, daysAgo)
  }
  for (const [daysAgo, value] of [[6, 0], [5, 0], [3, 0], [1, 9]] as const) {
    await measure('pending_actions', 'count', 'level', value, daysAgo)
  }

  const client = await connect()
  const comparison = await callJson(client, 'compare_periods', {})
  const of = (key: string) => comparison.items.find((item: any) => item.metricKey === key)

  // The backlog stood at nine at the end of both weeks, so nothing moved.
  assert.strictEqual(of('pending_actions').current, 9)
  assert.strictEqual(of('pending_actions').previous, 9)
  assert.strictEqual(of('pending_actions').change, 0)

  // Nothing in the catalogue is a flow today, so the other half of this rule
  // has no metric to be shown on. `reading` still carries it, and the first
  // flow metric to arrive is what should exercise it again.

  // And the figure an agent is given for a level is the figure the overview
  // gives it, so one conversation cannot hold two numbers for one metric.
  const overview = await callJson(client, 'get_project_overview')
  assert.strictEqual(overview.metrics.pending_actions.value, of('pending_actions').current)
})

test('a week is read as a week, whatever day it is asked on', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  const at = (date: string) => new Date(`${date}T00:00:00Z`)
  for (const [date, value] of [
    ['2026-10-12', 4], ['2026-10-18', 7],   // the week before
    ['2026-10-19', 8], ['2026-10-25', 2]    // the week named below
  ] as const) {
    await app.models.MetricSnapshot.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      metricKey: 'tasks_overdue',
      kind: 'level',
      unit: 'count',
      value,
      dimensionKey: '',
      // Local midnight of that date in UB, which is where a snapshot sits.
      periodStart: new Date(at(date).getTime() - 8 * 3_600_000),
      periodEnd: new Date(at(date).getTime() + 16 * 3_600_000),
      computedAt: new Date()
    })
  }

  const client = await connect()
  const comparison = await callJson(client, 'compare_periods', { weekOf: '2026-10-21' })

  // Any day of the week names it, and both windows snap to Monday and Sunday
  // — not to a span counted back from whenever this test happens to run.
  assert.deepStrictEqual(comparison.period, {
    current: { from: '2026-10-19', to: '2026-10-25' },
    previous: { from: '2026-10-12', to: '2026-10-18' }
  })

  const overdue = comparison.items.find((item: any) => item.metricKey === 'tasks_overdue')
  assert.strictEqual(overdue.current, 2)
  assert.strictEqual(overdue.previous, 7)
})

test('every number an agent is handed says what unit it is in', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // One of each unit.
  for (const [metricKey, unit, value] of [
    ['overdue_ratio', 'ratio', 0.322],
    ['oldest_pending_hours', 'hours', 176.337],
    ['pending_actions', 'count', 9]
  ] as const) {
    await app.models.MetricSnapshot.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      metricKey,
      kind: 'level',
      unit,
      value,
      dimensionKey: '',
      // Inside the reported week, not yesterday: asked on a Monday or a
      // Tuesday, yesterday falls in the week being lived through rather than
      // the one being reported on, and the comparison would find nothing.
      periodStart: dayInWeek(app.config.TIMEZONE, 1),
      periodEnd: dayInWeek(app.config.TIMEZONE, 0),
      computedAt: new Date()
    })
  }

  await app.models.HealthEvaluation.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    granularity: 'day',
    periodStart: new Date(Date.now() - 86_400_000),
    periodEnd: new Date(),
    status: 'at_risk',
    changed: true,
    evaluatedAt: new Date(),
    signals: [{
      signal: 'approval_backlog',
      severity: 'at_risk',
      metricKey: 'oldest_pending_hours',
      value: 176.337,
      threshold: 120,
      message: 'waiting'
    }]
  })

  await app.models.Insight.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    type: 'metric_trend',
    dedupKey: 'metric_trend:pending_actions:up',
    severity: 'medium',
    title: 'updates waiting for approval rose from 0 to 9 over the last week',
    body: 'nine against nothing',
    // The second is a metric the catalogue no longer has: a finding outlives
    // the metric it was written under, and a guessed unit is worse than none.
    evidence: [
      { metricKey: 'pending_actions', from: 0, to: 9 },
      { metricKey: 'activities_reported', to: 3 }
    ] as any,
    status: 'open',
    detectedAt: new Date(),
    lastSeenAt: new Date(),
    occurrences: 1
  })

  const client = await connect()
  const [overview, comparison, insights] = await Promise.all([
    callJson(client, 'get_project_overview'),
    callJson(client, 'compare_periods', {}),
    callJson(client, 'list_insights')
  ])

  // Every metric the overview answers with, judged against the catalogue
  // rather than a list written out here: a metric added later cannot slip
  // through without its unit.
  for (const [metricKey, reading] of Object.entries(overview.metrics)) {
    assert.strictEqual(
      (reading as any).unit,
      metricUnit(metricKey),
      `${metricKey} is handed over without its unit`
    )
  }

  assert.strictEqual(overview.metrics.overdue_ratio.unit, 'ratio')
  // The threshold is in the same unit as the value it is compared with.
  assert.strictEqual(overview.health.signals[0].unit, 'hours')
  assert.strictEqual(
    comparison.items.find((item: any) => item.metricKey === 'pending_actions').unit,
    'count'
  )
  assert.strictEqual(insights.items[0].evidence[0].unit, 'count')
  assert.strictEqual(insights.items[0].evidence[1].unit, null)
})

test('the overview carries the verdict and the reasons behind it', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  await app.models.HealthEvaluation.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    granularity: 'day',
    periodStart: new Date(Date.now() - 86_400_000),
    periodEnd: new Date(),
    status: 'at_risk',
    previousStatus: 'healthy',
    changed: true,
    evaluatedAt: new Date(),
    signals: [{
      signal: 'approval_backlog',
      severity: 'at_risk',
      metricKey: 'oldest_pending_hours',
      value: 52,
      threshold: 48,
      message: { mn: '52 цаг хүлээж байна', en: 'waiting 52 hours' }
    }]
  })

  const client = await connect()
  const overview = await callJson(client, 'get_project_overview')

  // One call, one read of the evaluation. It used to take two of each, and
  // every run asked for both.
  // The verdict and its reasons come from one document. They are written a
  // millisecond apart, and a block that read one field from each could say
  // «healthy» above the reasons it is not.
  assert.strictEqual(overview.health.status, 'at_risk')
  assert.strictEqual(overview.health.previousStatus, 'healthy')
  assert.strictEqual(overview.health.changed, true)
  assert.ok(overview.health.evaluatedAt)
  assert.strictEqual(overview.health.signals.length, 1)
  assert.strictEqual(overview.health.signals[0].signal, 'approval_backlog')
  assert.strictEqual(overview.health.signals[0].threshold, 48)
  // English: this is the agent's surface.
  assert.match(overview.health.signals[0].message, /waiting 52 hours/)
})

test('a project nobody has judged yet says so rather than inventing a reason', async (t) => {
  const { connect, callJson } = await setup(t)
  const client = await connect()

  const overview = await callJson(client, 'get_project_overview')

  assert.deepStrictEqual(overview.health.signals, [])
  assert.strictEqual(overview.health.previousStatus, null)
  assert.strictEqual(overview.health.changed, false)
})

test('a provider tool reaches this server only when it asks to', async (t) => {
  const { connect } = await setup(t)
  const client = await connect()

  const { tools } = await client.listTools()
  const names = tools.map((tool: any) => tool.name)

  // `list_tasks` and `list_stages` were written for somebody's weekly report
  // and reached the summary agent without anybody deciding they should. They
  // answer with per-task figures — a progress of 90% beside a project that
  // stands at 21% — and none of them can become evidence.
  assert.ok(!names.includes('list_tasks'))
  assert.ok(!names.includes('list_stages'))
  assert.ok(!names.includes('list_actions'))

  // And the one that asked for it is still here.
  assert.ok(names.includes('list_pending_approvals'))
})

test('an unknown tool and a bad argument come back as readable errors', async (t) => {
  const { connect } = await setup(t)
  const client = await connect()

  // Refused by the protocol layer, before any of our code runs — and reported
  // as a tool error rather than a thrown failure, so an agent can correct
  // itself instead of the whole run collapsing.
  const unknown = await client.callTool({ name: 'drop_database', arguments: {} })
  assert.strictEqual(unknown.isError, true)
  assert.match((unknown.content as any)[0].text, /not found/)

  // Arguments are checked against each tool's schema, so a mistyped metric key
  // never reaches the database: an empty result would read as "no data" when
  // the truth is "wrong question".
  const bad = await client.callTool({
    name: 'get_metric_series',
    arguments: { metricKey: 'made_up' }
  })
  assert.strictEqual(bad.isError, true)
  assert.match((bad.content as any)[0].text, /validation error/i)
  // The message lists the keys that do exist, which is what lets it recover.
  assert.match((bad.content as any)[0].text, /tasks_overdue/)

  const ok = await client.callTool({
    name: 'get_metric_series',
    arguments: { metricKey: 'tasks_overdue' }
  })
  assert.ok(!ok.isError)
})

test('a removed metric cannot be asked for by name', async (t) => {
  const { connect } = await setup(t)
  const client = await connect()

  for (const metricKey of [
    'activities_resolved',
    'activities_rejected',
    'claimed_progress_gap',
    'activities_reported',
    'pending_count_gap'
  ]) {
    const result = await client.callTool({ name: 'get_metric_series', arguments: { metricKey } })
    assert.strictEqual(result.isError, true, metricKey)
    assert.match((result.content as any)[0].text, /validation error/i)
  }
})

test('insights come back with the evidence behind them', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  await app.models.Insight.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    type: 'metric_trend',
    dedupKey: 'metric_trend:pending_actions:up',
    severity: 'high',
    title: 'updates waiting for approval rose 60% over the last week',
    body: 'Reported progress is waiting on a decision, and does not count towards progress until approved.',
    suggestedAction: 'Review the pending updates',
    evidence: [{ metricKey: 'pending_actions', from: 5, to: 8 }],
    status: 'open',
    detectedAt: new Date(Date.now() - 3 * 86_400_000),
    lastSeenAt: new Date(),
    occurrences: 3
  })

  const client = await connect()
  const insights = await callJson(client, 'list_insights')

  assert.strictEqual(insights.items.length, 1)
  assert.strictEqual(insights.items[0].evidence[0].metricKey, 'pending_actions')
  // A finding in its third day is a different matter from a new one.
  assert.strictEqual(insights.items[0].daysOpen, 3)
})

test('a removed metric is neither in the overview nor in the comparison', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // Both weeks measured, under a key that still exists and one that has since
  // left the catalogue.
  for (const metricKey of ['pending_actions', 'claimed_progress_gap']) {
    for (let day = 1; day <= 10; day++) {
      await app.models.MetricSnapshot.create({
        orgId: scope.orgId,
        projectId: scope.projectId,
        metricKey,
        kind: 'level',
        unit: 'count',
        value: day,
        dimensionKey: '',
        periodStart: new Date(Date.now() - day * 86_400_000),
        periodEnd: new Date(Date.now() - (day - 1) * 86_400_000),
        computedAt: new Date(Date.now() - (day - 1) * 86_400_000)
      } as any)
    }
  }

  const client = await connect()

  const overview = await callJson(client, 'get_project_overview')
  assert.deepStrictEqual(Object.keys(overview.metrics), ['pending_actions'])

  const comparison = await callJson(client, 'compare_periods', { days: 7 })
  assert.deepStrictEqual(comparison.items.map((item: any) => item.metricKey), ['pending_actions'])
})

test("a project with no provider is offered only the core's tools", async (t) => {
  const { app, connect } = await setup(t)
  await app.models.Integration.deleteOne({ _id: CONNECTION_ID })

  const client = await connect()
  const { tools } = await client.listTools()

  assert.ok(!tools.some((tool: any) => tool.name === 'list_pending_approvals'))
})

test("a provider's tool answers for its own connection and nothing else", async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // Collected by a connection this project no longer has. Its records are
  // still in the same project, and still not this connection's to report.
  const otherConnection = new Types.ObjectId()
  const item = await app.models.Task.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    integrationId: otherConnection,
    source: { externalId: '7', externalKey: '7.1' },
    type: 'task',
    title: 'Хуучин холболтын ажил',
    status: 'in_progress',
    contentHash: 'h7',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })
  await allcall(app).Action.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    taskId: item._id,
    integrationId: otherConnection,
    source: { externalId: '7', createdAt: new Date() },
    type: 'progress_reported',
    reviewState: 'pending',
    attachments: [],
    contentHash: 'c',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  const client = await connect()
  const pending = await callJson(client, 'list_pending_approvals')

  assert.deepStrictEqual(pending.items, [])
})

test('a day is named in the project timezone, not in UTC', async (t) => {
  const { app, scope, connect, callJson } = await setup(t)

  // Midnight in Ulaanbaatar, which is the instant the collector stores: the
  // same moment is still the day before in UTC. Counted back from today, so
  // the tool's default window of a fortnight never leaves the day behind.
  const start = new Date(Date.now() - 3 * 86_400_000)
  start.setUTCHours(16, 0, 0, 0)
  // Ulaanbaatar is eight hours ahead the year round, so this names the day
  // without asking the code under test what the day is.
  const expected = new Date(start.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)
  await app.models.MetricSnapshot.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    metricKey: 'tasks_overdue',
    granularity: 'day',
    periodStart: start,
    periodEnd: new Date(start.getTime() + 86_400_000),
    dimensionKey: '',
    kind: 'level',
    unit: 'count',
    value: 18,
    computedAt: start
  })

  const client = await connect()
  const series = await callJson(client, 'get_metric_series', { metricKey: 'tasks_overdue' })

  assert.deepStrictEqual(series.points, [{ date: expected, value: 18, sampleSize: null }])
})
