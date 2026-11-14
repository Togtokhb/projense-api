import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubOptions, StubProvider } from './stub-server'
import { collectMetrics } from '../../../src/modules/metrics/collector.service'
import { allcall } from './models'

async function setup (t: any, stubOptions: Pick<StubOptions, 'stages' | 'actions'> = {}) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub: StubProvider = await startStubProvider(stubOptions)
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: '112 System' }
  })
  const projectId = JSON.parse(project.payload).id

  const integration = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: '112 Task API',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: 'tester', password: 'secret' }
    }
  })

  const integrationId = JSON.parse(integration.payload).id
  const sync = () => app.inject({
    url: `/api/integrations/${integrationId}/sync`, method: 'POST', headers: admin.headers
  })

  return { app, admin, stub, projectId, integrationId, sync }
}

test('a sync writes tasks and actions', async (t) => {
  const { app, sync, projectId } = await setup(t)

  const res = await sync()
  const counts = JSON.parse(res.payload).counts

  assert.strictEqual(counts.tasksStored, 2)
  assert.strictEqual(counts.tasksCreated, 2)
  assert.strictEqual(counts.actionsStored, 2)
  assert.strictEqual(counts.actionsCreated, 2)

  const item = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(item?.projectId.toHexString(), projectId)
  assert.strictEqual(item?.status, 'in_progress')
  assert.strictEqual(item?.progress, 0)

  // An update names the task in the core's collection, not this provider's
  // own copy of it.
  const core = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  const actions = await allcall(app).Action.find({ taskId: core?._id })
  assert.strictEqual(actions.length, 2)
  assert.deepStrictEqual(
    actions.map((action: any) => action.reviewState).sort(),
    ['accepted', 'pending']
  )
})

test('running the same sync twice changes nothing', async (t) => {
  const { app, sync } = await setup(t)

  await sync()
  const first = await app.models.Task.findOne({ 'source.externalKey': '3.4' })

  const res = await sync()
  const counts = JSON.parse(res.payload).counts

  // Nothing new, nothing changed: the records were only seen again.
  assert.strictEqual(counts.tasksCreated, 0)
  assert.strictEqual(counts.tasksChanged, 0)
  assert.strictEqual(counts.actionsCreated, 0)
  assert.strictEqual(counts.actionsChanged, 0)
  assert.strictEqual(await app.models.Task.countDocuments(), 2)
  assert.strictEqual(await allcall(app).Action.countDocuments(), 2)

  const second = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  // Seen again, but not changed — the distinction "what changed since
  // yesterday" depends on.
  assert.strictEqual(
    second?.lastChangedAt.toISOString(),
    first?.lastChangedAt.toISOString()
  )
  assert.ok(second!.lastSeenAt.getTime() >= first!.lastSeenAt.getTime())
})

test('a changed status is detected and recorded', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  const before = await app.models.Task.findOne({ 'source.externalKey': '3.4' })

  stub.setStatus('3.4', 'COMPLETED')
  const res = await sync()

  assert.strictEqual(JSON.parse(res.payload).counts.tasksChanged, 1)

  const after = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(after?.status, 'done')
  // Two syncs can land in the same millisecond, so the hash is what shows the
  // change was noticed; the timestamp only has to not go backwards.
  assert.notStrictEqual(after?.contentHash, before?.contentHash)
  assert.ok(after!.lastChangedAt.getTime() >= before!.lastChangedAt.getTime())
  // Same record, not a second one.
  assert.strictEqual(after?._id.toHexString(), before?._id.toHexString())
  assert.strictEqual(await app.models.Task.countDocuments(), 2)
})

test('an approval is picked up and the waiting time becomes measurable', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  const pending = await allcall(app).Action.findOne({ 'source.externalId': '5' })
  assert.strictEqual(pending?.reviewState, 'pending')
  assert.strictEqual(pending?.resolvedAt, undefined)

  stub.approve('3.4')
  const res = await sync()

  const counts = JSON.parse(res.payload).counts
  assert.strictEqual(counts.actionsCreated, 0)
  assert.strictEqual(counts.actionsChanged, 1)

  const approved = await allcall(app).Action.findOne({ 'source.externalId': '5' })
  assert.strictEqual(approved?.reviewState, 'accepted')
  assert.strictEqual(approved?.sourceReviewState, 'APPROVED')
  assert.ok(approved?.resolvedAt instanceof Date)
  assert.strictEqual(approved?.reviewer?.name, 'Тогтох')
  assert.strictEqual(approved?.reviewComment, 'test accept')

  // Reported at 13:24 on 30 Aug, decided at 09:00 on 31 Aug.
  const waitedMs = approved!.resolvedAt!.getTime() - approved!.source.createdAt!.getTime()
  assert.ok(waitedMs > 19 * 3600_000 && waitedMs < 20 * 3600_000)

  // The task's own figure follows the approval, and nothing is left pending.
  const item = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(item?.progress, 100)
  assert.strictEqual(await allcall(app).Action.countDocuments({ reviewState: 'pending' }), 0)
})

test('a record the source stops returning is marked, not deleted', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  assert.strictEqual(await app.models.Task.countDocuments(), 2)

  stub.removeTask('3.4')
  const res = await sync()

  assert.strictEqual(JSON.parse(res.payload).counts.tasksMissing, 1)

  const gone = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  // Still there, with its history, and now flagged.
  assert.ok(gone)
  assert.ok(gone?.missingSince instanceof Date)
  assert.strictEqual(await app.models.Task.countDocuments(), 2)
  assert.strictEqual(await allcall(app).Action.countDocuments(), 2)
})

test('a record that comes back is no longer marked as missing', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  stub.removeTask('3.4')
  await sync()
  assert.ok((await app.models.Task.findOne({ 'source.externalKey': '3.4' }))?.missingSince)

  // A provider that returned an incomplete list once must not lose the record.
  const restored = await startStubProvider()
  t.after(() => restored.close())
  await app.models.Integration.updateOne({}, { 'config.baseUrl': restored.baseUrl })

  await sync()

  const item = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(item?.missingSince, undefined)
})

test('stored records stay inside their organization', async (t) => {
  const { app, sync } = await setup(t)
  await sync()

  const items = await app.models.Task.find({})
  const organizations = new Set(items.map((item: any) => item.orgId.toHexString()))

  assert.strictEqual(organizations.size, 1)
  // Every record says which connection it belongs to, and nothing repeats the
  // provider: these collections are AllCall's alone.
  for (const item of items) {
    assert.ok(item.integrationId)
    assert.ok(!('provider' in (item.source as object)))
  }

  const actions = await allcall(app).Action.find({})
  for (const action of actions) {
    assert.ok(action.integrationId)
    assert.ok(action.taskId)
  }
})

test('a provider that omits actions still yields tasks', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  // A payload with no actions on it: the tasks are still usable, the
  // reported-versus-accepted distinction simply cannot be made.
  const stub = await startStubProvider({ omitActions: true })
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: '112 System' }
  })
  const integration = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(project.payload).id,
      provider: 'allcall_pms',
      name: '112 Task API',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: 'tester', password: 'secret' }
    }
  })

  const res = await app.inject({
    url: `/api/integrations/${JSON.parse(integration.payload).id}/sync`,
    method: 'POST',
    headers: admin.headers
  })

  const counts = JSON.parse(res.payload).counts
  assert.strictEqual(JSON.parse(res.payload).status, 'success')
  assert.strictEqual(counts.tasksStored, 2)
  assert.strictEqual(counts.actionsStored, 0)

  const item = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(item?.status, 'in_progress')
  // The source still says work is waiting, which is why the run reports that
  // figure beside the updates it actually collected.
  assert.strictEqual(counts.pendingReported, 2)
})

test('two tasks may each have an action with the same id', async (t) => {
  const { app, sync, stub } = await setup(t)

  // Task 3 gets an action numbered 5, which task 3.4 already uses.
  stub.duplicateActionId('3', 5)
  const res = await sync()

  assert.strictEqual(JSON.parse(res.payload).counts.actionsCreated, 3)
  // Identity is the id within the task, so neither overwrites the other.
  assert.strictEqual(await allcall(app).Action.countDocuments({ 'source.externalId': '5' }), 2)

  const owners = await allcall(app).Action.find({ 'source.externalId': '5' })
  assert.notStrictEqual(
    owners[0].taskId.toHexString(),
    owners[1].taskId.toHexString()
  )
})

test('an action the source stops returning is marked, not deleted', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  assert.strictEqual(await allcall(app).Action.countDocuments(), 2)

  stub.removeAction('3.4', 5)
  const res = await sync()

  assert.strictEqual(JSON.parse(res.payload).counts.actionsMissing, 1)

  const gone = await allcall(app).Action.findOne({ 'source.externalId': '5' })
  assert.ok(gone)
  assert.ok(gone?.missingSince instanceof Date)
  // Nothing is lost, so a report that has already been counted stays countable.
  assert.strictEqual(await allcall(app).Action.countDocuments(), 2)
})

test('the actions of a vanished task stop waiting on anybody', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  const waiting = await allcall(app).Action.countDocuments({
    reviewState: 'pending',
    missingSince: { $exists: false }
  })
  assert.ok(waiting > 0)

  // The whole task goes, so the source never mentions its actions again
  // either — it does not report them as removed, it simply stops sending them.
  stub.removeTask('3.4')
  await sync()

  const orphan = await allcall(app).Action.findOne({ 'source.externalId': '5' })

  // The metrics count an approval by its own flag and never ask whether the
  // task it hangs from is still there. Left unmarked, this one goes on being
  // counted as waiting for a decision for good.
  assert.ok(orphan?.missingSince instanceof Date)
  assert.strictEqual(
    await allcall(app).Action.countDocuments({
      reviewState: 'pending',
      missingSince: { $exists: false }
    }),
    0
  )
})

test('a rejection is recorded with its reason', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  stub.reject('3.4', 'ERD дутуу байна')
  await sync()

  const rejected = await allcall(app).Action.findOne({ 'source.externalId': '5' })
  assert.strictEqual(rejected?.reviewState, 'rejected')
  assert.strictEqual(rejected?.reviewComment, 'ERD дутуу байна')
  assert.strictEqual(rejected?.reviewer?.name, 'Тогтох')
  assert.ok(rejected?.resolvedAt instanceof Date)
})

test('a payload the mapping cannot handle is reported instead of passed over', async (t) => {
  const { app, sync, stub } = await setup(t)

  // A status the mapping has never seen: the task and its actions cannot be
  // stored, and the run must say so.
  stub.setStatus('3.4', 'AWAITING_SIGNATURE')
  const res = await sync()

  const body = JSON.parse(res.payload)
  // A gap in what was collected, not a failed run: treating it as a failure
  // would leave a connection with one unrecognised status looking permanently
  // unhealthy.
  assert.strictEqual(body.status, 'success')
  assert.strictEqual(body.counts.tasksSkipped, 1)
  assert.strictEqual(body.counts.actionsSkipped, 2)
  // Each number with the noun that agrees with it.
  assert.strictEqual(body.warnings[0].message, '1 task and 2 updates could not be mapped')

  // Only the task that could be mapped was stored.
  assert.strictEqual(await app.models.Task.countDocuments(), 1)
})

test('a source counting more pending updates than were collected is reported', async (t) => {
  const { sync } = await setup(t)

  // 3.4 says two updates are waiting, but only one of its actions is.
  const res = await sync()
  const body = JSON.parse(res.payload)

  // The picture is incomplete, not wrong: the run still succeeds.
  assert.strictEqual(body.status, 'success')
  assert.ok(body.warnings.some((warning: any) =>
    warning.scope === 'tasks' &&
    warning.message === 'The source reports 2 pending updates, 1 was collected'))
  // Said once, in the warning: nothing reads these back as counts.
  assert.ok(!('pending' in body.counts))
})

test('pending counts that agree raise no warning', async (t) => {
  const { sync, stub } = await setup(t)

  // Without the approved action, the source counts the one pending update
  // that is collected.
  stub.removeAction('3.4', 4)
  const res = await sync()
  const body = JSON.parse(res.payload)

  assert.strictEqual(body.status, 'success')
  assert.ok(!body.warnings.some((warning: any) => /pending update/.test(warning.message)))
})

test('pending counts that cannot be compared leave the sync as it was', async (t) => {
  const { app, sync } = await setup(t)

  // The records are written; only the check on them fails.
  const original = allcall(app).Action.countDocuments
  allcall(app).Action.countDocuments = () => { throw new Error('count unavailable') }
  t.after(() => { allcall(app).Action.countDocuments = original })

  const res = await sync()
  const body = JSON.parse(res.payload)

  // A warning, not an error: storing the tasks itself succeeded.
  assert.strictEqual(body.status, 'success')
  assert.deepStrictEqual(body.errors, [])
  assert.ok(body.warnings.some((warning: any) =>
    warning.scope === 'tasks' && warning.message === 'Pending updates could not be compared: count unavailable'))
  assert.strictEqual(body.counts.tasksStored, 2)
  assert.strictEqual(body.counts.actionsStored, 2)
})

test('more pending updates collected than the source counts is reported too', async (t) => {
  // The source says nothing is waiting on 7.1, yet two of its updates are
  // still marked pending: the other direction of the same disagreement.
  const { sync } = await setup(t, {
    stages: [{
      id: 1,
      name: 'II үе шат',
      weight_percent: 100,
      nodes: [{
        id: 71,
        type: 'PROCESS',
        wbs: '7.1',
        name: 'Нэгтгэл',
        start_date: '2026-08-01',
        finish_date: '2026-12-01',
        status: 'IN_PROGRESS',
        progress_percent: 10,
        pending_updates: 0
      }]
    }],
    actions: {
      7.1: [1, 2].map((id) => ({
        id,
        user_id: 3,
        user_name: 'Батбэх',
        organization: 'ALLCALL',
        type: 'PROGRESS_CHANGED',
        files: [],
        progress_percent: 20 * id,
        created_at: '2026-09-01T00:00:00Z',
        workflow_status: 'PENDING'
      }))
    }
  })

  const res = await sync()
  const body = JSON.parse(res.payload)

  assert.strictEqual(body.status, 'success')
  assert.strictEqual(body.counts.actionsStored, 2)
  assert.deepStrictEqual(
    body.warnings.filter((warning: any) => /pending update/.test(warning.message)),
    [{ scope: 'tasks', message: 'The source reports 0 pending updates, 2 were collected' }]
  )
})

test('records already missing are not reported as newly missing again', async (t) => {
  const { app, sync, stub } = await setup(t)

  await sync()
  stub.removeTask('3.4')

  const first = await sync()
  assert.strictEqual(JSON.parse(first.payload).counts.tasksMissing, 1)

  // Nothing new disappeared, so an alert on this count must not fire again.
  const second = await sync()
  assert.strictEqual(JSON.parse(second.payload).counts.tasksMissing, 0)

  const gone = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.ok(gone?.missingSince instanceof Date)
})

test('nothing is marked missing on a first sync', async (t) => {
  const { app, sync } = await setup(t, {
    stages: [
      { id: 1, name: 'II үе шат', weight_percent: 60 },
      { id: 2, name: 'III үе шат', weight_percent: 40 }
    ]
  })

  const counts = JSON.parse((await sync()).payload).counts

  // Everything the source sent is present by definition. A filter stated the
  // wrong way round marks all of it instead, and the weighted figure then
  // quietly falls back to a plain average.
  assert.strictEqual(counts.stagesMissing, 0)
  assert.strictEqual(counts.tasksMissing, 0)
  assert.strictEqual(counts.actionsMissing, 0)
  assert.strictEqual(await allcall(app).Stage.countDocuments({ missingSince: { $exists: true } }), 0)
  assert.strictEqual(await app.models.Task.countDocuments({ missingSince: { $exists: true } }), 0)
  assert.strictEqual(
    await allcall(app).Action.countDocuments({ missingSince: { $exists: true } }),
    0
  )
})

test('a sync stores the weighted phases the source reports', async (t) => {
  const { app, sync } = await setup(t, {
    stages: [
      { id: 1, name: 'II үе шат', weight_percent: 60 },
      { id: 2, name: 'III үе шат', weight_percent: 40 }
    ]
  })

  const counts = JSON.parse((await sync()).payload).counts
  assert.strictEqual(counts.stages, 2)

  const stored = await allcall(app).Stage.findOne({ 'source.externalId': '1' })
  assert.strictEqual(stored?.name, 'II үе шат')
  assert.strictEqual(stored?.weightPercent, 60)
  // The phase's id is how work is matched to its weight, so the work has to
  // carry the same one the phase is stored under.
  const item = await app.models.Task.findOne({ 'source.externalKey': '3.4' })
  assert.strictEqual(item?.source.containerExternalId, stored?.source.externalId)
})

test('a phase that drops its dates keeps them, and the run says so', async (t) => {
  const { app, stub, sync } = await setup(t, {
    stages: [
      { id: 1, name: 'II үе шат', weight_percent: 60, start_date: '2026-08-05', finish_date: '2026-10-10' },
      { id: 2, name: 'III үе шат', weight_percent: 40, start_date: '2026-10-19', finish_date: '2027-04-01' }
    ]
  })
  await sync()

  // The phase is still reported; its schedule is not. Clearing it would put
  // the whole project onto its own span for the day, which moves the verdict
  // over a gap that has so far always closed on the next sync.
  stub.setStages([
    { id: 1, name: 'II үе шат', weight_percent: 60, start_date: '2026-08-05', finish_date: '2026-10-10' },
    { id: 2, name: 'III үе шат', weight_percent: 40 }
  ])
  const body = JSON.parse((await sync()).payload)

  const kept = await allcall(app).Stage.findOne({ 'source.externalId': '2' })
  assert.strictEqual(kept?.finishDate?.toISOString(), '2027-04-01T00:00:00.000Z')
  assert.ok(body.warnings.some((warning: any) => /III үе шат/.test(warning.message)))
})

test('a phase that never had dates is not reported as having lost them', async (t) => {
  const { stub, sync } = await setup(t, {
    stages: [{ id: 1, name: 'II үе шат', weight_percent: 100 }]
  })
  await sync()

  stub.setStages([{ id: 1, name: 'II үе шат', weight_percent: 100 }])
  const body = JSON.parse((await sync()).payload)

  assert.ok(!body.warnings.some((warning: any) => /without the dates/.test(warning.message)))
})

test('a phase the source stops reporting is marked, not deleted', async (t) => {
  const { app, stub, sync } = await setup(t, {
    stages: [
      { id: 1, name: 'II үе шат', weight_percent: 60 },
      { id: 2, name: 'III үе шат', weight_percent: 40 }
    ]
  })

  await sync()
  stub.setStages([{ id: 1, name: 'II үе шат', weight_percent: 100 }])
  const counts = JSON.parse((await sync()).payload).counts

  assert.strictEqual(counts.stagesMissing, 1)

  // Kept, so an old figure stays explainable, and no longer carrying weight.
  const gone = await allcall(app).Stage.findOne({ 'source.externalId': '2' })
  assert.ok(gone?.missingSince)
  // And the one that is still reported is still here. Asserting only that the
  // vanished phase was marked let an inverted filter pass: everything was
  // marked on the first sync, and the count came out right by accident.
  const present = await allcall(app).Stage.findOne({ 'source.externalId': '1' })
  assert.strictEqual(present?.missingSince, undefined)
  // The weight that is still there was updated rather than duplicated.
  assert.strictEqual(await allcall(app).Stage.countDocuments({}), 2)
  const kept = await allcall(app).Stage.findOne({ 'source.externalId': '1' })
  assert.strictEqual(kept?.weightPercent, 100)
})

test('phases sharing a name are reported rather than merged in silence', async (t) => {
  const { app, sync } = await setup(t, {
    stages: [
      { id: 1, name: 'II үе шат', weight_percent: 60 },
      { id: 2, name: 'II үе шат', weight_percent: 40 }
    ]
  })

  const body = JSON.parse((await sync()).payload)

  // Both are stored; what cannot be done is telling their weights apart, since
  // work is matched to a phase by name.
  assert.strictEqual(await allcall(app).Stage.countDocuments({}), 2)
  assert.strictEqual(body.status, 'success')
  assert.ok(body.warnings.some((warning: any) =>
    warning.scope === 'stages' && warning.message.includes('II үе шат')))
})

test('a provider that weights nothing stores no phases, and is still measured', async (t) => {
  const { app, sync, projectId } = await setup(t, { stages: [] })

  const counts = JSON.parse((await sync()).payload).counts
  assert.strictEqual(counts.stages, 0)
  assert.strictEqual(await allcall(app).Stage.countDocuments({}), 0)

  const snapshot = await app.models.MetricSnapshot.findOne({
    projectId, metricKey: 'progress_ratio'
  })
  // Still measured — the plain average of the work, with no weights to apply.
  assert.ok(snapshot)
})

test('the weighted figure reaches the metrics from end to end', async (t) => {
  const { app, sync, projectId } = await setup(t)

  await sync()

  const snapshot = await app.models.MetricSnapshot.findOne({
    projectId, metricKey: 'progress_ratio'
  })
  // One phase at full weight, holding one piece of work reported at nothing
  // done. The figure exists and is zero, which is a measurement — unlike its
  // absence, which is not.
  assert.ok(snapshot)
  assert.strictEqual(snapshot?.value, 0)
  assert.strictEqual(snapshot?.sampleSize, 1)

  // And the project's own percentage, which is what the portfolio list shows.
  const project = await app.models.Project.findById(projectId)
  assert.strictEqual(project?.progress, 0)
})

test("a sync moves the project's percentage, not only the snapshots", async (t) => {
  const { app, stub, sync, projectId } = await setup(t)

  // The heading and the work both reported as finished, in a single phase.
  stub.setStatus('3', 'COMPLETED')
  stub.setStatus('3.4', 'COMPLETED')
  stub.approve('3.4')

  await sync()

  const project = await app.models.Project.findById(projectId)
  // The one piece of work under the phase is at a hundred, so the phase is and
  // so is the project. The heading is not counted beside it.
  assert.strictEqual(project?.progress, 100)
})

test('disconnecting leaves nothing to measure, and nothing is reported in its place', async (t) => {
  const { app, admin, integrationId, projectId, sync } = await setup(t)

  await sync()
  assert.ok(await app.models.MetricSnapshot.findOne({ projectId, metricKey: 'progress_ratio' }))

  const res = await app.inject({
    url: `/api/integrations/${integrationId}`, method: 'DELETE', headers: admin.headers
  })
  assert.strictEqual(res.statusCode, 200)
  // The disconnect answer says nothing about phases; nobody has to act on it.
  assert.deepStrictEqual(Object.keys(JSON.parse(res.payload)).includes('stagesMarkedMissing'), false)

  const stage = await allcall(app).Stage.findOne({})
  assert.ok(stage?.missingSince)

  await app.models.MetricSnapshot.deleteMany({})
  await collectMetrics(app, { orgId: stage!.orgId, projectId: stage!.projectId })

  // With no connection left, nothing is measured from the records at all:
  // not zeros, which would claim somebody counted and found no work, but no
  // figures. The project keeps showing the last ones it had.
  assert.strictEqual(await app.models.MetricSnapshot.findOne({ metricKey: 'tasks_total' }), null)
  assert.strictEqual(await app.models.MetricSnapshot.findOne({ metricKey: 'progress_ratio' }), null)
})
