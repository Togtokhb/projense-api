import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { Measurement, collectMetrics, computeMetrics } from '../../../src/modules/metrics/collector.service'
import { allcall } from '../../providers/allcall-pms/models'
import { MetricKey } from '../../../src/modules/metrics/metric-catalog'

const CONNECTION_ID = new Types.ObjectId()

/**
 * Metrics are computed from stored records, so these tests write the records
 * directly instead of going through a provider: the formulas are the subject,
 * not the collection pipeline. The work goes to the core's collection, which
 * is where the figures are counted from; the phases and the updates on the
 * work are AllCall's own.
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

  const scope = { orgId: admin.organization._id, projectId: project._id }

  // The records below belong to this connection, and a provider measures what
  // its connection collected — so it has to exist, and be open.
  await app.models.Integration.create({
    _id: CONNECTION_ID,
    ...scope,
    provider: 'allcall_pms',
    role: 'tasks',
    name: 'PMS',
    config: {},
    credentials: { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' },
    credentialHint: 'x'
  })

  let sequence = 0
  const addItem = async (fields: Record<string, unknown>) => {
    sequence++
    const { stageExternalId, ...rest } = fields
    return app.models.Task.create({
      ...scope,
      integrationId: CONNECTION_ID,
      source: {
        externalId: String(sequence),
        externalKey: `3.${sequence}`,
        containerExternalId: stageExternalId
      },
      type: 'task',
      title: `Task ${sequence}`,
      status: 'in_progress',
      contentHash: `hash-${sequence}`,
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastChangedAt: new Date(),
      ...rest
    })
  }

  const addActivity = async (taskId: Types.ObjectId, fields: Record<string, unknown>) => {
    sequence++
    return allcall(app).Action.create({
      ...scope,
      taskId,
      integrationId: CONNECTION_ID,
      source: { externalId: String(sequence) },
      type: 'progress_reported',
      reviewState: 'pending',
      attachments: [],
      contentHash: `hash-a-${sequence}`,
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastChangedAt: new Date(),
      ...fields
    })
  }

  const stageIds = new Map<string, string>()

  const addStage = async (
    name: string,
    weightPercent: number,
    dates?: { startDate: string; finishDate: string }
  ) => {
    sequence++
    stageIds.set(name, String(sequence))
    return allcall(app).Stage.create({
      ...scope,
      integrationId: CONNECTION_ID,
      source: {
        externalId: String(sequence)
      },
      name,
      weightPercent,
      ...(dates
        ? { startDate: new Date(dates.startDate), finishDate: new Date(dates.finishDate) }
        : {}),
      firstSeenAt: new Date(),
      lastSeenAt: new Date()
    })
  }

  /**
   * Places a piece of work in a phase. Work is joined to its phase by the
   * phase's id, so a name nothing was stored under keeps an id of its own
   * rather than falling in with the phases that were.
   */
  const inStage = (name: string) => ({ stageExternalId: stageIds.get(name) ?? `unknown:${name}` })

  const snapshotOf = async (key: string) =>
    app.models.MetricSnapshot.findOne({ ...scope, metricKey: key })

  const valueOf = async (key: string) => {
    const doc = await app.models.MetricSnapshot.findOne({ ...scope, metricKey: key })
    return doc?.value
  }

  return { app, scope, addItem, addActivity, addStage, inStage, valueOf, snapshotOf, project }
}

test('counts tasks by state, ignoring the ones the source dropped', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  await addItem({ status: 'done' })
  await addItem({ status: 'in_progress' })
  await addItem({ status: 'todo', missingSince: new Date() })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  // A record the source stopped returning is history rather than something
  // still to do, and this is how work taken out of the plan leaves the totals.
  assert.strictEqual(await valueOf('tasks_total'), 2)
  assert.strictEqual(await valueOf('tasks_done'), 1)
  // One of the two that count is finished, and the other has reported
  // nothing: half the work, however it is counted.
  assert.strictEqual(await valueOf('progress_ratio'), 0.5)
})

test('an item is overdue only once its due date is in the past locally', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  await addItem({ status: 'in_progress', dueDate: new Date('2026-08-20T00:00:00Z') })
  await addItem({ status: 'in_progress', dueDate: new Date('2026-09-10T00:00:00Z') })
  // Finished work cannot be overdue, however late it was.
  await addItem({ status: 'done', dueDate: new Date('2026-08-01T00:00:00Z') })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  assert.strictEqual(await valueOf('tasks_overdue'), 1)
  assert.strictEqual(await valueOf('overdue_ratio'), 0.3333)
})

test('late to start is work not begun whose due date has not passed yet', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  const started = new Date('2026-08-20T00:00:00Z')
  const later = new Date('2026-09-20T00:00:00Z')

  await addItem({ status: 'todo', startDate: started, dueDate: later })
  // No due date to pass: still only late to start.
  await addItem({ status: 'todo', startDate: started })
  // Past its due date as well, so it is overdue and counted there alone.
  await addItem({ status: 'todo', startDate: started, dueDate: new Date('2026-08-25T00:00:00Z') })
  await addItem({ status: 'in_progress', startDate: started, dueDate: later })
  await addItem({ status: 'todo', startDate: new Date('2026-09-05T00:00:00Z'), dueDate: later })
  await addItem({ status: 'todo', dueDate: later })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  assert.strictEqual(await valueOf('tasks_start_overdue'), 2)
  assert.strictEqual(await valueOf('tasks_overdue'), 1)
})

test('work with no due date is counted, and is never overdue', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  await addItem({ status: 'todo' })
  await addItem({ status: 'in_progress' })
  await addItem({ status: 'done' })
  await addItem({ status: 'todo', dueDate: new Date('2026-09-20T00:00:00Z') })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  assert.strictEqual(await valueOf('tasks_undated'), 2)
  assert.strictEqual(await valueOf('tasks_overdue'), 0)
})

test('what is due soon is the week ahead, not the seven days ahead', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  // Measured on Tuesday 1 September; the week it counts against is Monday the
  // 7th to Sunday the 13th, local. Both ends are tested from the wrong side:
  // a seven-day horizon would have taken the 6th and dropped the 13th.
  await addItem({ status: 'in_progress', dueDate: new Date('2026-09-06T15:00:00Z') })
  await addItem({ status: 'in_progress', dueDate: new Date('2026-09-06T16:30:00Z') })
  await addItem({ status: 'in_progress', dueDate: new Date('2026-09-13T15:00:00Z') })
  await addItem({ status: 'in_progress', dueDate: new Date('2026-09-13T16:30:00Z') })
  // Finished inside the week: there is nothing left to do about it.
  await addItem({ status: 'done', dueDate: new Date('2026-09-08T04:00:00Z') })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  assert.strictEqual(await valueOf('tasks_due_soon'), 2)
})

test('the week ahead is the same one all week, so the figure does not drift', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  await addItem({ status: 'in_progress', dueDate: new Date('2026-09-08T04:00:00Z') })

  // Monday and the Sunday after it point at the same week, so the report reads
  // the same answer whichever day of the week it last measured.
  for (const at of ['2026-08-31T06:00:00Z', '2026-09-06T06:00:00Z']) {
    await collectMetrics(app, { ...scope, at: new Date(at) })
    assert.strictEqual(await valueOf('tasks_due_soon'), 1, at)
  }
})

test('schedule variance says whether progress keeps up with elapsed time', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  // Project runs 1 Aug to 1 Oct; on 1 September just over half has elapsed.
  await addItem({ status: 'done' })
  await addItem({ status: 'in_progress' })
  await addItem({ status: 'in_progress' })
  await addItem({ status: 'in_progress' })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T00:00:00Z') })

  const expected = await valueOf('expected_progress_ratio')
  assert.ok(expected! > 0.49 && expected! < 0.52, `expected ~0.5, got ${expected}`)

  // A quarter done against half the time gone: behind plan.
  assert.strictEqual(await valueOf('schedule_variance'), Number((0.25 - expected!).toFixed(4)))
  assert.ok(await valueOf('schedule_variance')! < 0)
})

test('a project without dates gets no schedule metrics rather than invented ones', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)
  await app.models.Project.updateOne(
    { _id: scope.projectId },
    { $unset: { startDate: '', targetDate: '' } }
  )
  await addItem({ status: 'done' })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  assert.strictEqual(await valueOf('expected_progress_ratio'), undefined)
  assert.strictEqual(await valueOf('schedule_variance'), undefined)
  // The metrics that do not depend on the plan are still there.
  assert.strictEqual(await valueOf('tasks_total'), 1)
})

test('measures what is waiting and how long the oldest has waited', async (t) => {
  const { app, scope, addItem, addActivity, valueOf } = await setup(t)

  const item = await addItem({ status: 'in_progress', progress: 0 })
  await addActivity(item._id, {
    reviewState: 'pending',
    reportedProgress: 100,
    integrationId: CONNECTION_ID,
    source: { externalId: 'a1', createdAt: new Date('2026-08-30T13:24:00Z') }
  })
  await addActivity(item._id, {
    reviewState: 'pending',
    reportedProgress: 60,
    integrationId: CONNECTION_ID,
    source: { externalId: 'a2', createdAt: new Date('2026-08-31T10:00:00Z') }
  })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T13:24:00Z') })

  // Reported twice, it is still one piece of work waiting on a decision.
  assert.strictEqual(await valueOf('pending_actions'), 1)
  // From 30 August 13:24 to 1 September 13:24.
  assert.strictEqual(await valueOf('oldest_pending_hours'), 48)
})

test('a second piece of work waiting is a second thing to decide', async (t) => {
  const { app, scope, addItem, addActivity, valueOf } = await setup(t)

  for (const externalId of ['a1', 'a2']) {
    const item = await addItem({ status: 'in_progress', progress: 0 })
    await addActivity(item._id, {
      reviewState: 'pending',
      reportedProgress: 100,
      integrationId: CONNECTION_ID,
      source: { externalId, createdAt: new Date('2026-08-31T10:00:00Z') }
    })
  }

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T10:00:00Z') })

  assert.strictEqual(await valueOf('pending_actions'), 2)
})

test('recomputing the same day updates the row instead of adding another', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)
  await addItem({ status: 'done' })

  const at = new Date('2026-09-01T06:00:00Z')
  const first = await collectMetrics(app, { ...scope, at })
  const countAfterFirst = await app.models.MetricSnapshot.countDocuments()

  // Both instants fall on 1 September locally: 14:00 and 17:00 in Ulaanbaatar.
  await addItem({ status: 'in_progress' })
  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T09:00:00Z') })

  assert.strictEqual(await app.models.MetricSnapshot.countDocuments(), countAfterFirst)
  assert.strictEqual(first.metricsWritten > 0, true)
  // The later measurement of the same day wins.
  assert.strictEqual(await valueOf('tasks_total'), 2)
})

test('a new local day gets its own row', async (t) => {
  const { app, scope, addItem } = await setup(t)
  await addItem({ status: 'done' })

  // 23:00 and 01:00 local are different days, though only two hours apart.
  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T15:00:00Z') })
  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T17:00:00Z') })

  const rows = await app.models.MetricSnapshot.find({ ...scope, metricKey: 'tasks_total' })
  assert.strictEqual(rows.length, 2)
  assert.notStrictEqual(
    rows[0].periodStart.toISOString(),
    rows[1].periodStart.toISOString()
  )
})

test('metrics belong to one project and one organization', async (t) => {
  const { app, scope, addItem } = await setup(t)
  await addItem({ status: 'done' })
  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  const snapshots = await app.models.MetricSnapshot.find({})
  assert.ok(snapshots.length > 0)
  for (const snapshot of snapshots) {
    assert.strictEqual(snapshot.orgId.toHexString(), scope.orgId.toHexString())
    assert.strictEqual(snapshot.projectId.toHexString(), scope.projectId.toHexString())
  }
})

const AT = { at: new Date('2026-09-01T06:00:00Z') }

test('weights each phase the way the source does', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf } = await setup(t)

  // Two phases, one worth four times the other. The light phase is finished
  // and the heavy one has not started, so counting tasks and counting weight
  // give different answers — which is the whole point of keeping the weights.
  await addStage('I үе шат', 20)
  await addStage('II үе шат', 80)

  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  await addItem({ ...inStage('II үе шат'), status: 'todo', progress: 0 })

  await collectMetrics(app, { ...scope, ...AT })

  // 20 × 100 + 80 × 0, over the weight present.
  assert.strictEqual(await valueOf('progress_ratio'), 0.2)
  // Two of three tasks are finished — a different question, and one the
  // counts answer rather than the ratio.
  assert.strictEqual(await valueOf('tasks_done'), 2)
  assert.strictEqual(await valueOf('tasks_total'), 3)
})

test('counts how far each piece of work has got, not just whether it is finished', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf } = await setup(t)

  await addStage('I үе шат', 100)
  await addItem({ ...inStage('I үе шат'), status: 'in_progress', progress: 90 })
  await addItem({ ...inStage('I үе шат'), status: 'in_progress', progress: 60 })

  await collectMetrics(app, { ...scope, ...AT })

  assert.strictEqual(await valueOf('progress_ratio'), 0.75)
  // Nothing is finished, and the figure still says three quarters: counting
  // only what is closed is what used to put these two with the untouched ones.
  assert.strictEqual(await valueOf('tasks_done'), 0)
})

test('a phase with nothing recorded against it counts as nothing done', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf } = await setup(t)

  await addStage('I үе шат', 50)
  await addStage('V үе шат', 50)
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })

  await collectMetrics(app, { ...scope, ...AT })

  // Half, not all. Leaving the untouched phase out would divide by a smaller
  // total and report a project twice as far along as anything measured says.
  // One of the two that count is finished, and the other has reported
  // nothing: half the work, however it is counted.
  assert.strictEqual(await valueOf('progress_ratio'), 0.5)
})

test('weights that do not add up are reported in proportion, not low', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf } = await setup(t)

  await addStage('I үе шат', 20)
  await addStage('II үе шат', 30)

  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  await addItem({ ...inStage('II үе шат'), status: 'todo', progress: 0 })

  await collectMetrics(app, { ...scope, ...AT })

  // 2000 over the 50 that is actually there. Dividing by a hundred instead
  // would say 0.2 and understate every such plan for ever.
  assert.strictEqual(await valueOf('progress_ratio'), 0.4)
})

test('headings do not pull the phase average around', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf } = await setup(t)

  await addStage('I үе шат', 100)
  await addItem({ ...inStage('I үе шат'), status: 'in_progress', progress: 50 })
  // A heading carrying its own rolled-up figure. Counting it beside the work
  // it summarises would weigh that work twice.
  await addItem({
    ...inStage('I үе шат'),
    status: 'in_progress',
    progress: 50,
    isContainer: true
  })

  await collectMetrics(app, { ...scope, ...AT })

  // One of the two that count is finished, and the other has reported
  // nothing: half the work, however it is counted.
  assert.strictEqual(await valueOf('progress_ratio'), 0.5)
  assert.strictEqual(await valueOf('tasks_total'), 1)
})

test('says how much work the weighted figure was built from', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf, snapshotOf } = await setup(t)

  await addStage('I үе шат', 100)
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  // Under a phase name no stored phase matches, so it is counted nowhere.
  await addItem({ ...inStage('Тодорхойгүй шат'), status: 'done', progress: 100 })

  await collectMetrics(app, { ...scope, ...AT })

  const snapshot = await snapshotOf('progress_ratio')
  // Three active items, two of them behind the figure: the gap is how a name
  // that matches nothing becomes visible instead of silently vanishing.
  assert.strictEqual(await valueOf('tasks_total'), 3)
  assert.strictEqual(snapshot?.sampleSize, 2)
  assert.strictEqual(snapshot?.value, 1)
})

test('a source that weights nothing gets the plain average', async (t) => {
  const { app, scope, addItem, inStage, valueOf } = await setup(t)

  // No phases stored, so there are no weights to apply. The same question is
  // answered with what there is rather than left unanswered.
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  await addItem({ ...inStage('I үе шат'), status: 'in_progress', progress: 40 })

  await collectMetrics(app, { ...scope, ...AT })

  assert.strictEqual(await valueOf('progress_ratio'), 0.7)
})

test('a phase the source stopped returning stops carrying weight', async (t) => {
  const { app, scope, addItem, addStage, inStage, valueOf } = await setup(t)

  await addStage('I үе шат', 50)
  const gone = await addStage('V үе шат', 50)
  await allcall(app).Stage.updateOne({ _id: gone._id }, { missingSince: new Date() })

  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })

  await collectMetrics(app, { ...scope, ...AT })

  assert.strictEqual(await valueOf('progress_ratio'), 1)
})

test("the project's own percentage follows the weighted figure", async (t) => {
  const { app, scope, addItem, addStage, inStage, project } = await setup(t)

  await addStage('I үе шат', 20)
  await addStage('II үе шат', 80)
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  await addItem({ ...inStage('II үе шат'), status: 'todo', progress: 0 })

  await collectMetrics(app, { ...scope, ...AT })

  // 20, not the 50 that counting finished tasks would give. The portfolio
  // column and the weekly report have to agree.
  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 20)
})

test('without weighted phases the percentage follows the count', async (t) => {
  const { app, scope, addItem, project } = await setup(t)

  await addItem({ status: 'done' })
  await addItem({ status: 'done' })
  await addItem({ status: 'todo' })

  await collectMetrics(app, { ...scope, ...AT })

  // 0.6667 stored as a whole percent.
  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 67)
})

test('a project with no work recorded reads as nothing done', async (t) => {
  const { app, scope, project } = await setup(t)

  await app.models.Project.updateOne({ _id: project._id }, { progress: 42 })
  await collectMetrics(app, { ...scope, ...AT })

  // Zero, not the 42 left over from before. `progress_ratio` reports zero for
  // a project with nothing in it rather than reporting nothing, and the
  // percentage follows it: a figure that stayed at 42 with no work behind it
  // would be the stalest kind of wrong.
  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 0)
})

test('a phase claiming more than a hundred per cent cannot push it past full', async (t) => {
  const { app, scope, addItem, addStage, inStage, project } = await setup(t)

  await addStage('I үе шат', 100)
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  const over = await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  // Written the way a sync writes it. `create` would be refused by the model's
  // own bounds, but an upsert is not validated — which is exactly how a figure
  // like this reaches the database in the first place.
  await app.models.Task.updateOne({ _id: over._id }, { $set: { progress: 140 } })

  await collectMetrics(app, { ...scope, ...AT })

  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 100)
})

test('a provider with no percentage of its own is still measured by its statuses', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  // Jira and Planner have no percent-complete field, so nothing arrives in
  // `progress` for any of their issues. Reading only that number would leave a
  // project whose every issue is closed at nought per cent for ever.
  await addItem({ status: 'done' })
  await addItem({ status: 'done' })
  await addItem({ status: 'in_progress' })
  await addItem({ status: 'todo' })

  await collectMetrics(app, { ...scope, ...AT })

  assert.strictEqual(await valueOf('progress_ratio'), 0.5)
})

test('being finished outranks the figure that came with it', async (t) => {
  const { app, scope, addItem, valueOf } = await setup(t)

  // The source closed it and left the percentage behind. Of the two the
  // source gave, closing it is the stronger statement.
  await addItem({ status: 'done', progress: 40 })

  await collectMetrics(app, { ...scope, ...AT })

  assert.strictEqual(await valueOf('progress_ratio'), 1)
})

test("expected progress follows each phase's own calendar", async (t) => {
  const { app, scope, addItem, addStage, inStage, snapshotOf, valueOf } = await setup(t)

  await addStage('I үе шат', 50, { startDate: '2026-08-01', finishDate: '2026-08-31' })
  await addStage('II үе шат', 50, { startDate: '2026-09-01', finishDate: '2026-09-30' })
  await addItem({ ...inStage('I үе шат'), status: 'done' })

  // The first phase ends on the 31st and the second opens on the 1st. The
  // finish date is the whole of its day, so the first is exactly spent here
  // and the second has not begun — no day belongs to neither.
  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T00:00:00Z') })
  assert.strictEqual(await valueOf('expected_progress_ratio'), 0.5)

  // Said out loud, so a reader can tell which of the two answers this is.
  assert.strictEqual((await snapshotOf('expected_progress_ratio'))?.sampleSize, 2)

  // Halfway through the second phase: all of the first and half of the second.
  // A different local day, so this lands in its own row rather than replacing
  // the one above.
  await collectMetrics(app, { ...scope, at: new Date('2026-09-16T00:00:00Z') })

  const [latest] = await app.models.MetricSnapshot
    .find({ ...scope, metricKey: 'expected_progress_ratio' })
    .sort({ periodStart: -1 })
    .limit(1)
  assert.strictEqual(latest.value, 0.75)
})

test('a plan whose phases are not all dated falls back to the project span', async (t) => {
  const { app, scope, addStage, snapshotOf, valueOf } = await setup(t)

  await addStage('I үе шат', 50, { startDate: '2026-08-01', finishDate: '2026-08-31' })
  // No dates on this one.
  await addStage('II үе шат', 50)

  // Weighing the dated phase against a total that leaves the other out would
  // report a project further along than it is, so the project's own span —
  // 1 Aug to 1 Oct, half gone — answers instead.
  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T00:00:00Z') })

  const expected = await valueOf('expected_progress_ratio')
  assert.ok(expected! > 0.49 && expected! < 0.52, `expected ~0.5, got ${expected}`)
  assert.strictEqual((await snapshotOf('expected_progress_ratio'))?.sampleSize, undefined)
})

test('the project carries what is expected of it as well as what is done', async (t) => {
  const { app, scope, addItem, addStage, inStage, project } = await setup(t)

  await addStage('I үе шат', 50, { startDate: '2026-08-01', finishDate: '2026-08-31' })
  await addStage('II үе шат', 50, { startDate: '2026-09-01', finishDate: '2026-09-30' })
  await addItem({ ...inStage('I үе шат'), status: 'done' })
  await addItem({ ...inStage('II үе шат'), status: 'todo' })

  await collectMetrics(app, { ...scope, at: new Date('2026-09-01T00:00:00Z') })

  // Both on the row, so the portfolio can show one against the other without
  // a measurement lookup for every project it lists.
  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 50)
  assert.strictEqual(stored?.expectedProgress, 50)
})

test('a project nothing dates shows no expectation rather than an empty one', async (t) => {
  const { app, scope, addItem, project } = await setup(t)

  // The fixture's project has dates, so they go before anything is measured.
  await app.models.Project.updateOne(
    { _id: project._id },
    { $unset: { startDate: '', targetDate: '' }, $set: { expectedProgress: 40 } }
  )
  await addItem({ status: 'done' })

  await collectMetrics(app, { ...scope, ...AT })

  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 100)
  // Removed, not left at the figure a previous run worked out from dates the
  // project no longer has.
  assert.strictEqual(stored?.expectedProgress, undefined)
})

/**
 * Computing and storing are separate steps, so a caller can look at the
 * figures without leaving rows or a changed project behind.
 */
async function seedEverything (
  app: any,
  scope: any,
  addItem: any,
  addActivity: any,
  addStage: any,
  inStage: any
) {
  await addStage('I үе шат', 50, { startDate: '2026-08-01', finishDate: '2026-08-31' })
  await addStage('II үе шат', 50, { startDate: '2026-09-01', finishDate: '2026-09-30' })
  await addItem({ ...inStage('I үе шат'), status: 'done', progress: 100 })
  const item = await addItem({
    ...inStage('II үе шат'),
    status: 'in_progress',
    progress: 40,
    dueDate: new Date('2026-08-20T00:00:00Z')
  })
  await addActivity(item._id, {
    reviewState: 'pending',
    integrationId: CONNECTION_ID,
    source: { externalId: 'p1', createdAt: new Date('2026-08-31T06:00:00Z') }
  })
  await addActivity(item._id, {
    reviewState: 'accepted',
    integrationId: CONNECTION_ID,
    source: { externalId: 'd1', createdAt: new Date('2026-08-31T18:00:00Z') },
    resolvedAt: new Date('2026-09-01T03:00:00Z')
  })
}

const ALL_KEYS = [
  'expected_progress_ratio',
  'oldest_pending_hours',
  'overdue_ratio',
  'pending_actions',
  'progress_ratio',
  'schedule_variance',
  'tasks_done',
  'tasks_due_soon',
  'tasks_overdue',
  'tasks_start_overdue',
  'tasks_total',
  'tasks_undated'
]

const comparable = (rows: Array<{ key: string; value: number; sampleSize?: number | null }>) =>
  rows
    .map((row) => ({ key: row.key, value: row.value, sampleSize: row.sampleSize ?? null }))
    .sort((a, b) => a.key.localeCompare(b.key))

test('computing the metrics stores nothing', async (t) => {
  const { app, scope, addItem, addActivity, addStage, inStage, project } = await setup(t)
  await seedEverything(app, scope, addItem, addActivity, addStage, inStage)
  await app.models.Project.updateOne({ _id: project._id }, { progress: 42, expectedProgress: 13 })

  const measurements = await computeMetrics(app, { ...scope, ...AT })

  assert.deepStrictEqual(measurements.map((measurement) => measurement.key).sort(), ALL_KEYS)
  // 50 × 100 + 50 × 40, over the hundred present: what the project would be
  // set to, had anything been written.
  assert.strictEqual(measurements.find((measurement) => measurement.key === 'progress_ratio')?.value, 0.7)

  assert.strictEqual(await app.models.MetricSnapshot.countDocuments(), 0)
  const stored = await app.models.Project.findById(project._id)
  assert.strictEqual(stored?.progress, 42)
  assert.strictEqual(stored?.expectedProgress, 13)
})

test('what is stored is exactly what was computed for the same instant', async (t) => {
  const { app, scope, addItem, addActivity, addStage, inStage } = await setup(t)
  await seedEverything(app, scope, addItem, addActivity, addStage, inStage)

  const computed: Measurement[] = await computeMetrics(app, { ...scope, ...AT })
  const { metricsWritten } = await collectMetrics(app, { ...scope, ...AT })

  const rows = await app.models.MetricSnapshot.find({ ...scope })
  const stored = comparable(rows.map((row: any) => ({
    key: row.metricKey,
    value: row.value,
    sampleSize: row.sampleSize
  })))

  assert.strictEqual(computed.length, ALL_KEYS.length)
  assert.deepStrictEqual(stored, comparable(computed))
  assert.strictEqual(metricsWritten, computed.length)
  for (const row of rows) {
    assert.strictEqual(row.computedAt.toISOString(), AT.at.toISOString())
  }
})

test('an empty project still computes its zeros, and stores nothing', async (t) => {
  const { app, scope } = await setup(t)

  const measurements = await computeMetrics(app, { ...scope, ...AT })
  const valueOf = (key: string) => measurements.find((measurement) => measurement.key === key)?.value

  assert.strictEqual(valueOf('tasks_total'), 0)
  assert.strictEqual(valueOf('progress_ratio'), 0)
  assert.strictEqual(valueOf('pending_actions'), 0)
  assert.strictEqual(await app.models.MetricSnapshot.countDocuments(), 0)

  const { metricsWritten } = await collectMetrics(app, { ...scope, ...AT })
  assert.strictEqual(metricsWritten, measurements.length)
  assert.strictEqual(await app.models.MetricSnapshot.countDocuments(), measurements.length)
})

test('collecting twice at the same instant leaves the same rows', async (t) => {
  const { app, scope, addItem, addActivity, addStage, inStage } = await setup(t)
  await seedEverything(app, scope, addItem, addActivity, addStage, inStage)

  await collectMetrics(app, { ...scope, ...AT })
  const first = await app.models.MetricSnapshot.find({ ...scope }).sort({ metricKey: 1 }).lean()
  await collectMetrics(app, { ...scope, ...AT })
  const second = await app.models.MetricSnapshot.find({ ...scope }).sort({ metricKey: 1 }).lean()

  assert.strictEqual(second.length, first.length)
  assert.deepStrictEqual(
    second.map((row: any) => [String(row._id), row.metricKey, row.value, row.computedAt.toISOString()]),
    first.map((row: any) => [String(row._id), row.metricKey, row.value, row.computedAt.toISOString()])
  )
})

test('a closed connection is not measured at all', async (t) => {
  const { app, scope, addItem } = await setup(t)
  await addItem({ status: 'done' })
  await app.models.Integration.updateOne({ _id: CONNECTION_ID }, { status: 'disabled' })

  const measurements = await computeMetrics(app, { ...scope, at: new Date('2026-09-01T06:00:00Z') })

  // Nothing recomputed from what it last collected; only what is true today.
  // How old that last collection is belongs to `isStale`, which still counts
  // the connection.
  assert.deepStrictEqual(measurements, [])
})

test('a project with no connection gets no task figures, not zeros', async (t) => {
  const { app, scope, project } = await setup(t)
  await app.models.Integration.deleteOne({ _id: CONNECTION_ID })
  await app.models.Project.updateOne({ _id: project._id }, { progress: 42 })

  // Nothing to read and nothing to be stale about: freshness is a fact about
  // connections, and there are none.
  const measurements = await computeMetrics(app, { ...scope, ...AT })
  assert.deepStrictEqual(measurements.map((measurement) => measurement.key), [])

  // And the project keeps the last figure it had rather than a zero.
  await collectMetrics(app, { ...scope, ...AT })
  assert.strictEqual((await app.models.Project.findById(project._id))?.progress, 42)
})

test('a provider is kept to the metrics it declares', async (t) => {
  const { app, scope } = await setup(t)
  const runtime = app.providers.allcall_pms
  const original = runtime.measure
  t.after(() => { runtime.measure = original })

  // A key it does not declare, and most of its required ones missing. Cast
  // because the catalogue no longer has it: this is a provider whose idea of
  // what it measures has drifted from what it declares.
  runtime.measure = async () => [
    { key: 'tasks_total', value: 3 },
    { key: 'claimed_progress_gap' as MetricKey, value: 999 }
  ]

  const measurements = await computeMetrics(app, { ...scope, ...AT })

  assert.strictEqual(measurements.find((m) => m.key === 'tasks_total')?.value, 3)
  // Dropped rather than stored: a figure for a concept nothing declares would
  // be read afterwards as a measurement.
  assert.ok(!measurements.some((m) => (m.key as string) === 'claimed_progress_gap'))
})
