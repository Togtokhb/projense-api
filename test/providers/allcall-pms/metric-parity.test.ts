import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubOptions, StubProvider } from './stub-server'
import { collectMetrics } from '../../../src/modules/metrics/collector.service'
import { METRIC_KEYS } from '../../../src/modules/metrics/metric-catalog'
import { dayBounds } from '../../../src/shared/time'

/**
 * Golden metric output for an AllCall PMS project.
 *
 * Pins, number for number, what the collector produces today from data that
 * came in through the real path: stub provider -> client -> flatten -> mapper
 * -> task storage -> stage storage -> collector. It exists so that moving the
 * provider code and renaming its collections can be shown to change nothing.
 * The values are the current output; a later change that moves one of them has
 * to be deliberate and has to update this file.
 */

/** The day of the zone matters: "overdue" and "today" are local. Pinned. */
const TIMEZONE = 'Asia/Ulaanbaatar'

/**
 * The instant measured at: noon in Ulaanbaatar. The period is the local day,
 * 2026-09-14T16:00Z to 2026-09-15T16:00Z.
 */
const AT = new Date('2026-09-15T04:00:00Z')

/**
 * When the connection is said to have last synced. The sync itself stamps the
 * wall clock, which cannot be injected, so the stamp is overwritten with this
 * fixed instant after the real sync has run. Three hours before `AT`.
 */
const LAST_SYNC = new Date('2026-09-15T01:00:00Z')

const STAGES: StubOptions['stages'] = [
  {
    id: 101,
    name: 'I үе шат',
    weight_percent: 20,
    start_date: '2026-08-01',
    finish_date: '2026-08-31',
    nodes: [
      {
        // A heading. It carries figures of its own (done, 100%, pending
        // updates) which must not be counted beside its children.
        id: 10,
        type: 'MODULE',
        wbs: '1',
        name: 'Шинжилгээ',
        start_date: '2026-08-01',
        finish_date: '2026-08-31',
        status: 'COMPLETED',
        progress_percent: 100,
        pending_updates: 2,
        children: [
          {
            id: 11,
            parent_id: 10,
            type: 'PROCESS',
            wbs: '1.1',
            name: 'Шаардлага цуглуулах',
            start_date: '2026-08-01',
            finish_date: '2026-08-15',
            status: 'COMPLETED',
            progress_percent: 100,
            pending_updates: 0
          },
          {
            // Done but reporting 90: finished counts as 100.
            id: 12,
            parent_id: 10,
            type: 'PROCESS',
            wbs: '1.2',
            name: 'Шаардлага батлах',
            start_date: '2026-08-16',
            finish_date: '2026-08-31',
            status: 'COMPLETED',
            progress_percent: 90,
            pending_updates: 0
          }
        ]
      }
    ]
  },
  {
    id: 102,
    name: 'II үе шат',
    weight_percent: 30,
    start_date: '2026-09-01',
    finish_date: '2026-09-30',
    nodes: [
      {
        // In progress, overdue, and the provider says three updates wait
        // where only two are collected.
        id: 21,
        type: 'PROCESS',
        wbs: '2.1',
        name: 'Өгөгдлийн сан',
        start_date: '2026-09-01',
        finish_date: '2026-09-10',
        status: 'IN_PROGRESS',
        progress_percent: 40,
        pending_updates: 3
      },
      {
        // Not started and no progress figure at all.
        //
        // Due at a timestamp inside AT's local day but before UTC midnight:
        // the local period starts 2026-09-14T16:00Z, so this is not overdue.
        // Measured on UTC days (period start 2026-09-15T00:00Z) it would be.
        id: 22,
        type: 'PROCESS',
        wbs: '2.2',
        name: 'API',
        start_date: '2026-09-10',
        finish_date: '2026-09-14T20:00:00Z',
        status: 'NOT_STARTED',
        pending_updates: 1
      },
      {
        id: 24,
        type: 'PROCESS',
        wbs: '2.4',
        name: 'Орчин бэлтгэх',
        start_date: '2026-09-01',
        finish_date: '2026-09-05',
        status: 'COMPLETED',
        progress_percent: 100,
        pending_updates: 0
      }
    ]
  },
  {
    id: 103,
    name: 'III үе шат',
    weight_percent: 50,
    start_date: '2026-10-01',
    finish_date: '2026-12-31',
    nodes: [
      {
        id: 31,
        type: 'PROCESS',
        wbs: '3.1',
        name: 'Тест',
        start_date: '2026-10-01',
        finish_date: '2026-11-30',
        status: 'IN_PROGRESS',
        progress_percent: 10,
        pending_updates: 0
      },
      {
        // Blocked, due 2026-09-14 (a date, so UTC midnight): overdue on the
        // local day and on the UTC day alike.
        id: 32,
        type: 'PROCESS',
        wbs: '3.2',
        name: 'Нэвтрүүлэлт',
        start_date: '2026-09-01',
        finish_date: '2026-09-14',
        status: 'IN_PROGRESS',
        pending_updates: 0
      }
    ]
  }
]

const action = (fields: Record<string, unknown>) => ({
  user_id: 3,
  user_name: 'Батбэх',
  organization: 'ALLCALL',
  type: 'PROGRESS_CHANGED',
  files: [],
  ...fields
})

const ACTIONS: StubOptions['actions'] = {
  1: [],
  1.1: [
    // Accepted long before the period: not a decision of the day.
    action({
      id: 111,
      progress_percent: 100,
      created_at: '2026-08-10T00:00:00Z',
      workflow_status: 'APPROVED',
      reviewed_at: '2026-08-12T00:00:00Z',
      reviewer_name: 'Тогтох',
    })
  ],
  2.1: [
    // Oldest pending update: 50 hours before AT.
    action({ id: 211, progress_percent: 70, created_at: '2026-09-13T02:00:00Z', workflow_status: 'PENDING' }),
    // Pending, reported inside the period.
    action({ id: 212, progress_percent: 60, created_at: '2026-09-15T01:00:00Z', workflow_status: 'PENDING' }),
    // Accepted inside the period after 72 hours.
    action({
      id: 213,
      progress_percent: 40,
      created_at: '2026-09-12T00:00:00Z',
      workflow_status: 'APPROVED',
      reviewed_at: '2026-09-15T00:00:00Z',
      reviewer_name: 'Тогтох',
    })
  ],
  2.2: [
    // Pending, reported inside the period (20:00Z is 04:00 local on the 15th).
    action({ id: 221, progress_percent: 20, created_at: '2026-09-14T20:00:00Z', workflow_status: 'PENDING' }),
    // Reported before the period, rejected inside it after 16 hours.
    action({
      id: 222,
      progress_percent: 50,
      created_at: '2026-09-14T10:00:00Z',
      workflow_status: 'REJECTED',
      reviewed_at: '2026-09-15T02:00:00Z',
      reviewer_name: 'Тогтох',
      review_comment: 'нотолгоо дутуу'
    })
  ]
}

/**
 * A second organisation, on its own stub, synced alongside the first.
 *
 * Here so a query that loses its orgId/projectId filter shows up as a changed
 * number in the first project rather than passing unnoticed. Its phases share
 * the first project's names — progress groups work by phase name — but carry
 * different weights and dates; it has overdue work, pending updates, a
 * decision inside the period, and an older sync.
 *
 * Phase I carries the stub's default plan: heading '3' over 3.4 (in progress
 * at 0%, due 2026-08-20, two pending updates reported), with the default
 * actions 5 (pending, 100%) and 4 (approved in August).
 */
const OTHER_STAGES: StubOptions['stages'] = [
  { id: 101, name: 'I үе шат', weight_percent: 40, start_date: '2026-08-01', finish_date: '2026-08-20' },
  {
    id: 102,
    name: 'II үе шат',
    weight_percent: 40,
    start_date: '2026-08-21',
    finish_date: '2026-09-20',
    nodes: [
      {
        id: 41,
        type: 'PROCESS',
        wbs: '4.1',
        name: 'Интеграц',
        start_date: '2026-08-21',
        finish_date: '2026-09-01',
        status: 'IN_PROGRESS',
        progress_percent: 50,
        pending_updates: 1
      }
    ]
  },
  { id: 103, name: 'III үе шат', weight_percent: 20, start_date: '2026-09-21', finish_date: '2026-10-31', nodes: [] }
]

const OTHER_ACTIONS: StubOptions['actions'] = {
  3: [],
  3.4: [
    action({ id: 5, progress_percent: 100, created_at: '2026-08-30T13:24:13.509124Z', workflow_status: 'PENDING' }),
    action({
      id: 4,
      progress_percent: 100,
      created_at: '2026-08-30T13:23:53.330927Z',
      workflow_status: 'APPROVED',
      reviewed_at: '2026-08-31T09:00:00.000000Z',
      reviewer_name: 'Тогтох',
    })
  ],
  4.1: [
    // Pending, reported inside the period.
    action({ id: 411, progress_percent: 60, created_at: '2026-09-15T00:00:00Z', workflow_status: 'PENDING' }),
    // Rejected inside the period after 27 hours.
    action({
      id: 412,
      progress_percent: 90,
      created_at: '2026-09-14T00:00:00Z',
      workflow_status: 'REJECTED',
      reviewed_at: '2026-09-15T03:00:00Z',
      reviewer_name: 'Тогтох',
    })
  ]
}

/** The other organisation's last sync: six hours before AT, older than the first's. */
const OTHER_LAST_SYNC = new Date('2026-09-14T22:00:00Z')

/**
 * A second project in the first organisation, on the other organisation's
 * plan. The realistic slip is a query that keeps orgId and drops projectId;
 * this project is what makes that show in the first project's numbers. Its
 * last sync is older than either of the others: nine hours before AT.
 */
const SIBLING_LAST_SYNC = new Date('2026-09-14T19:00:00Z')

type Row = { key: string; value: number; sampleSize?: number }

/**
 * An organisation with one project and one AllCall connection, synced through
 * the API against a stub of its own.
 */
async function connectedProject (
  app: any,
  t: any,
  options: {
    org: string;
    /** An existing session in `org`, reused rather than signing in again. */
    admin?: Awaited<ReturnType<typeof signIn>>;
    project: Record<string, unknown>;
    stub: StubOptions;
    counts: { tasksStored: number; actionsStored: number; stages: number };
  }
) {
  const admin = options.admin ?? await signIn(app, { org: options.org, role: 'admin' })
  const stub: StubProvider = await startStubProvider(options.stub)
  t.after(() => stub.close())

  const projectRes = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: options.project
  })
  assert.strictEqual(projectRes.statusCode, 201, projectRes.payload)
  const project = JSON.parse(projectRes.payload)

  const integrationRes = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: project.id,
      provider: 'allcall_pms',
      name: '112 Task API',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: 'tester', password: 'secret' }
    }
  })
  assert.strictEqual(integrationRes.statusCode, 201, integrationRes.payload)
  const integration = JSON.parse(integrationRes.payload)

  const sync = await app.inject({
    url: `/api/integrations/${integration.id}/sync`,
    method: 'POST',
    headers: admin.headers
  })
  const syncBody = JSON.parse(sync.payload)
  assert.strictEqual(syncBody.status, 'success', sync.payload)
  assert.strictEqual(syncBody.counts.tasksStored, options.counts.tasksStored)
  assert.strictEqual(syncBody.counts.actionsStored, options.counts.actionsStored)
  assert.strictEqual(syncBody.counts.stages, options.counts.stages)

  // The sync stamps the wall clock; see LAST_SYNC.
  const connection = await app.models.Integration.findById(integration.id)
  assert.ok(connection?.lastSuccessfulSyncAt)

  const collect = async () => {
    const stored = (await app.models.Project.findById(project.id))!
    const result = await collectMetrics(app, { orgId: stored.orgId, projectId: stored._id, at: AT })
    const period = dayBounds(AT, TIMEZONE)
    const docs = await app.models.MetricSnapshot
      .find({ orgId: stored.orgId, projectId: stored._id, periodStart: period.start })
      .lean()

    const rows: Row[] = docs
      .map((doc: any) => ({
        key: doc.metricKey,
        value: doc.value,
        ...(doc.sampleSize === undefined || doc.sampleSize === null ? {} : { sampleSize: doc.sampleSize })
      }))
      // By code point, so the order does not depend on the machine's locale.
      .sort((a: Row, b: Row) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

    return { result, rows, period }
  }

  return { admin, project, integration, collect }
}

async function setup (t: any) {
  const app = await build(t, { TIMEZONE })
  await resetDatabase(app)

  const main = await connectedProject(app, t, {
    org: 'Alpha',
    project: {
      name: '112 System',
      startDate: '2026-08-01T00:00:00.000Z',
      targetDate: '2026-12-31T00:00:00.000Z'
    },
    stub: { stages: STAGES, actions: ACTIONS },
    // Every node arrived, the heading included.
    counts: { tasksStored: 8, actionsStored: 6, stages: 3 }
  })

  const other = await connectedProject(app, t, {
    org: 'Beta',
    project: {
      name: '112 System',
      startDate: '2026-07-01T00:00:00.000Z',
      targetDate: '2026-10-31T00:00:00.000Z'
    },
    stub: { stages: OTHER_STAGES, actions: OTHER_ACTIONS },
    counts: { tasksStored: 3, actionsStored: 4, stages: 3 }
  })

  const sibling = await connectedProject(app, t, {
    org: 'Alpha',
    admin: main.admin,
    project: {
      name: '112 Sibling',
      startDate: '2026-07-01T00:00:00.000Z',
      targetDate: '2026-11-30T00:00:00.000Z'
    },
    stub: { stages: OTHER_STAGES, actions: OTHER_ACTIONS },
    counts: { tasksStored: 3, actionsStored: 4, stages: 3 }
  })

  await app.models.Integration.updateOne(
    { _id: main.integration.id },
    { $set: { lastSuccessfulSyncAt: LAST_SYNC } }
  )
  await app.models.Integration.updateOne(
    { _id: sibling.integration.id },
    { $set: { lastSuccessfulSyncAt: SIBLING_LAST_SYNC } }
  )
  await app.models.Integration.updateOne(
    { _id: other.integration.id },
    { $set: { lastSuccessfulSyncAt: OTHER_LAST_SYNC } }
  )

  // The syncs measured the wall-clock day on their own. Those rows are not
  // what this test pins, and on an unlucky clock they could share AT's period.
  await app.models.MetricSnapshot.deleteMany({})

  return { app, main, other, sibling }
}

test('a synced AllCall project measures exactly as it does today', async (t) => {
  const { app, main } = await setup(t)
  const { project } = main

  const { result, rows, period } = await main.collect()

  assert.strictEqual(period.start.toISOString(), '2026-09-14T16:00:00.000Z')

  // Active work: 1.1, 1.2, 2.1, 2.2, 2.4, 3.1, 3.2. Not the heading '1'.
  const expected: Row[] = [
    // Resolved in the period: 213 (72h) and 222 (16h); average 44h. 111 was
    // Stage dates: I fully elapsed (20 * 1); II from 09-01 to the end of
    // 09-30, 14d4h of 30d gone (30 * 0.47222); III not begun (50 * 0).
    // (20 + 14.1667) / 100.
    { key: 'expected_progress_ratio', value: 0.3417, sampleSize: 3 },
    // 211 created 2026-09-13T02:00Z, 50 hours before AT.
    { key: 'oldest_pending_hours', value: 50 },
    // 2 overdue of 7.
    { key: 'overdue_ratio', value: 0.2857 },
    // 211 and 212 are the same task reported twice; 221 is a second task.
    { key: 'pending_actions', value: 2 },
    // Per stage, done counts 100: I avg(100, 100) = 100; II avg(40, 0, 100)
    // = 46.667; III avg(10, 0) = 5. Weighted: (20*100 + 30*46.667 + 50*5)
    // / 100 / 100 = 0.365. Sample: 2 + 3 + 2 items.
    { key: 'progress_ratio', value: 0.365, sampleSize: 7 },
    // 0.365 - 0.3417.
    { key: 'schedule_variance', value: 0.0233 },
    // 1.1, 1.2, 2.4.
    { key: 'tasks_done', value: 3 },
    // Nothing falls in the week after AT's own, which is what this counts:
    // the plan here ends on 2026-09-14 or runs to December.
    { key: 'tasks_due_soon', value: 0 },
    // 2.1 (due 09-10) and 3.2 (due 09-14T00:00Z). Not 2.2, due 09-14T20:00Z,
    // which is after the local day began; on UTC days this would read 3.
    { key: 'tasks_overdue', value: 2 },
    // 2.2: not started, begun 09-10, and due 09-14T20:00Z, which is not past.
    { key: 'tasks_start_overdue', value: 1 },
    { key: 'tasks_total', value: 7 },
    { key: 'tasks_undated', value: 0 }
  ]

  assert.deepStrictEqual(rows, expected)
  assert.strictEqual(result.metricsWritten, expected.length)

  // Every metric the catalog defines is exercised here.
  assert.deepStrictEqual(
    [...METRIC_KEYS].sort(),
    expected.map((row) => row.key)
  )

  // The project's own figures follow the measurement: 36.5% and 34.17%,
  // rounded to whole percent.
  const stored = await app.models.Project.findById(project.id).lean()
  assert.strictEqual(stored?.progress, 37)
  assert.strictEqual(stored?.expectedProgress, 34)
})

test('the other organisation measures its own project and nothing else', async (t) => {
  const { app, main, other } = await setup(t)

  // Measured after the first project, so a filter dropped in either direction
  // shows up in one of the two tables.
  await main.collect()
  const { result, rows } = await other.collect()

  // Active work: 3.4 and 4.1; heading '3' excluded.
  const expected: Row[] = [
    // 412 only; 4 was resolved in August. 2026-09-14T00:00Z to
    // I fully elapsed (40 * 1); II from 08-21 to the end of 09-20, 25d4h of
    // 31d gone (40 * 0.81183); III not begun. (40 + 32.4731) / 100.
    { key: 'expected_progress_ratio', value: 0.7247, sampleSize: 3 },
    // OTHER_LAST_SYNC, six hours before AT.
    // 5, created 2026-08-30T13:24:13.509Z (stored to the millisecond):
    // 360h + 14h35m46.491s before AT = 374.59625h. Floating point puts the
    // half just below .5 when rounding to four places, hence ...62.
    { key: 'oldest_pending_hours', value: 374.5962 },
    // Both overdue: 3.4 due 08-20, 4.1 due 09-01.
    { key: 'overdue_ratio', value: 1 },
    // 5 and 411.
    { key: 'pending_actions', value: 2 },
    // I avg(0) = 0; II avg(50) = 50; III nothing. (40*0 + 40*50 + 20*0)
    // / 100 / 100.
    { key: 'progress_ratio', value: 0.2, sampleSize: 2 },
    // 0.2 - 0.7247.
    { key: 'schedule_variance', value: -0.5247 },
    { key: 'tasks_done', value: 0 },
    { key: 'tasks_due_soon', value: 0 },
    { key: 'tasks_overdue', value: 2 },
    { key: 'tasks_start_overdue', value: 0 },
    { key: 'tasks_total', value: 2 },
    { key: 'tasks_undated', value: 0 }
  ]

  assert.deepStrictEqual(rows, expected)
  assert.strictEqual(result.metricsWritten, expected.length)

  const stored = await app.models.Project.findById(other.project.id).lean()
  assert.strictEqual(stored?.progress, 20)
  assert.strictEqual(stored?.expectedProgress, 72)
})

test('a disconnected AllCall project keeps its last figures rather than zeros', async (t) => {
  const { app, main } = await setup(t)
  const { admin, integration, project, collect } = main

  // What the sync in setup left on the project, before the connection goes.
  const before = await app.models.Project.findById(project.id).lean()

  const removed = await app.inject({
    url: `/api/integrations/${integration.id}`,
    method: 'DELETE',
    headers: admin.headers
  })
  assert.strictEqual(removed.statusCode, 200, removed.payload)

  const { result, rows } = await collect()

  // No task system is connected, so nothing is measured from records: no zero
  // counts and no progress, and no expectation either, since it is the
  // provider that knows what the plan expects.
  const expected: Row[] = [
  ]

  assert.deepStrictEqual(rows, expected)
  assert.strictEqual(result.metricsWritten, expected.length)

  // The figures the project showed stay as they were.
  const stored = await app.models.Project.findById(project.id).lean()
  assert.strictEqual(stored?.progress, 37)
  assert.strictEqual(stored?.progress, before?.progress)
  assert.strictEqual(stored?.expectedProgress, before?.expectedProgress)
})

test('a second project in the same organisation measures only itself', async (t) => {
  const { app, main, other, sibling } = await setup(t)

  // Measured after the others, so a filter dropped in either direction shows
  // up in one of the tables.
  await main.collect()
  await other.collect()
  const { result, rows } = await sibling.collect()

  // The other organisation's plan, so the same figures as there except where
  // the project's own dates and the connection's sync time come in.
  const expected: Row[] = [
    // From the phases' own dates, so as for the other organisation.
    { key: 'expected_progress_ratio', value: 0.7247, sampleSize: 3 },
    // SIBLING_LAST_SYNC, nine hours before AT.
    { key: 'oldest_pending_hours', value: 374.5962 },
    { key: 'overdue_ratio', value: 1 },
    { key: 'pending_actions', value: 2 },
    { key: 'progress_ratio', value: 0.2, sampleSize: 2 },
    { key: 'schedule_variance', value: -0.5247 },
    { key: 'tasks_done', value: 0 },
    { key: 'tasks_due_soon', value: 0 },
    { key: 'tasks_overdue', value: 2 },
    { key: 'tasks_start_overdue', value: 0 },
    { key: 'tasks_total', value: 2 },
    { key: 'tasks_undated', value: 0 }
  ]

  assert.deepStrictEqual(rows, expected)
  assert.strictEqual(result.metricsWritten, expected.length)

  const stored = await app.models.Project.findById(sibling.project.id).lean()
  assert.strictEqual(stored?.progress, 20)
  assert.strictEqual(stored?.expectedProgress, 72)
})
