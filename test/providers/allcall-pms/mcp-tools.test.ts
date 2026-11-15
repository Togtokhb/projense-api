import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { allcall } from './models'
import { weekBounds } from '../../../src/shared/time'

const UB = 'Asia/Ulaanbaatar'
const DAY = 86_400_000

const thisWeek = weekBounds(new Date(), UB)
const nextWeek = weekBounds(new Date(thisWeek.end.getTime() + DAY / 2), UB)

/** A date-only value as the sync stores it. */
const day = (key: string) => new Date(`${key}T00:00:00Z`)

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const project = await app.models.Project.create({ orgId: admin.organization._id, name: '112 System' })

  const scope = {
    orgId: admin.organization._id,
    projectId: project._id,
    integrationId: new Types.ObjectId(),
    projectName: project.name
  }
  const models = allcall(app)
  let sequence = 0

  const task = (fields: Record<string, unknown> = {}) => {
    sequence++
    const { stageExternalId = '0', ...rest } = fields as { stageExternalId?: string }
    return app.models.Task.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      integrationId: scope.integrationId,
      source: {
        externalId: String(sequence),
        externalKey: `1.${sequence}`,
        containerExternalId: stageExternalId
      },
      type: 'task',
      title: `Task ${sequence}`,
      status: 'in_progress',
      isContainer: false,
      contentHash: 'h',
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastChangedAt: new Date(),
      ...rest
    })
  }

  const report = (taskDoc: any, fields: Record<string, unknown>) => {
    sequence++
    return models.Action.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      integrationId: scope.integrationId,
      taskId: taskDoc._id,
      source: { externalId: String(sequence), createdAt: (fields.createdAt as Date | undefined) ?? new Date() },
      type: 'progress_reported',
      reportedProgress: 100,
      reviewState: 'accepted',
      attachments: [],
      contentHash: 'a',
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastChangedAt: new Date(),
      ...fields
    })
  }

  const runtime = app.providers.allcall_pms
  const run = (name: string, args: Record<string, unknown> = {}) =>
    runtime.mcpTools.find((tool: any) => tool.name === name)!.run({ scope, timeZone: UB }, args) as Promise<any>

  return { app, scope, models, task, report, run }
}

test('list_stages gives each phase its progress, its tasks and whether it is under way', async (t) => {
  const { scope, models, task, run } = await setup(t)
  const stage = (name: string, order: number, fields: Record<string, unknown> = {}) => models.Stage.create({
    orgId: scope.orgId,
    projectId: scope.projectId,
    integrationId: scope.integrationId,
    source: { externalId: String(order) },
    name,
    order,
    weightPercent: 50,
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    ...fields
  })

  await stage('II үе шат', 1, { startDate: day('2099-01-01'), finishDate: day('2099-12-31') })
  await stage('I үе шат', 0, { startDate: day('2020-01-01'), finishDate: day('2020-12-31') })
  await stage('III үе шат', 2, { startDate: day(thisWeek.firstDay), finishDate: day(nextWeek.lastDay) })

  await task({ status: 'done', progress: 100 })
  await task({ status: 'in_progress', progress: 50, dueDate: day('2020-06-01') })
  await task({ status: 'todo', stageExternalId: '1' })

  const stages = await run('list_stages')

  assert.deepStrictEqual(stages.map((s: any) => [s.name, s.progress, s.active]), [
    // Its dates are past, but work in it is still going.
    ['I үе шат', 75, true],
    ['II үе шат', 0, false],
    // Nothing in it yet, but today falls within its dates.
    ['III үе шат', 0, true]
  ])
  assert.deepStrictEqual(stages[0].tasks, { total: 2, done: 1, inProgress: 1, todo: 0, overdue: 1 })
  assert.deepStrictEqual(stages[2].tasks, { total: 0, done: 0, inProgress: 0, todo: 0, overdue: 0 })
})

// Monday 2 to Sunday 8 March 2026 in Ulaanbaatar, which is UTC+8.
const WEEK = { weekOf: '2026-03-04' }
const at = (iso: string) => new Date(iso)

test('list_actions lists what was reported in the week and what was decided in it', async (t) => {
  const { task, report, run } = await setup(t)
  const waiting = await task({ title: 'RBAC' })
  const closed = await task({ title: 'Role', status: 'done' })
  const returned = await task({ title: 'MFA' })

  await report(waiting, {
    createdAt: at('2026-03-03T02:00:00Z'),
    reportedProgress: 70,
    reviewState: 'pending',
    comment: 'Half of the rules',
    author: { name: 'Uranchimeg', organization: 'ALLCALL' },
    attachments: [{ name: 'rules.pdf' }]
  })
  // Reported the week before, accepted in this one.
  await report(closed, {
    createdAt: at('2026-02-26T02:00:00Z'),
    resolvedAt: at('2026-03-02T02:00:00Z'),
    reviewer: { name: 'Bold' }
  })
  await report(returned, {
    createdAt: at('2026-03-04T02:00:00Z'),
    resolvedAt: at('2026-03-05T02:00:00Z'),
    reviewState: 'rejected',
    reviewer: { name: 'Bold' },
    reviewComment: 'No test evidence'
  })
  await report(returned, { createdAt: at('2026-03-06T02:00:00Z'), type: 'comment', reviewState: 'none', comment: 'Evidence added' })
  // Reported and decided outside the week.
  await report(closed, { createdAt: at('2026-02-20T02:00:00Z'), resolvedAt: at('2026-02-21T02:00:00Z') })
  await report(waiting, { createdAt: at('2026-03-10T02:00:00Z'), reviewState: 'pending' })

  const result = await run('list_actions', WEEK)

  assert.deepStrictEqual(result.period, { from: '2026-03-02', to: '2026-03-08' })
  assert.strictEqual(result.total, 4)
  assert.strictEqual(result.truncated, false)
  assert.deepStrictEqual(
    result.items.map((item: any) => [item.task, item.state, item.reportedInWeek, item.decidedInWeek]),
    [
      ['Role', 'accepted', false, true],
      ['RBAC', 'pending', true, false],
      ['MFA', 'rejected', true, true],
      ['MFA', 'none', true, false]
    ]
  )

  const [accepted, pending, rejected, comment] = result.items
  assert.strictEqual(accepted.taskStatus, 'done')
  assert.strictEqual(accepted.decidedBy, 'Bold')
  assert.strictEqual(accepted.waitedHours, 96)

  assert.strictEqual(pending.claimsProgress, 70)
  assert.strictEqual(pending.reportedBy, 'Uranchimeg')
  assert.deepStrictEqual(pending.attachments, ['rules.pdf'])
  assert.strictEqual(pending.decidedAt, null)
  // Still waiting, so measured to now rather than left blank.
  assert.ok(pending.waitedHours > 0)

  assert.strictEqual(rejected.decisionComment, 'No test evidence')
  assert.strictEqual(rejected.waitedHours, 24)

  assert.strictEqual(comment.type, 'comment')
  assert.strictEqual(comment.waitedHours, null)
})

test('list_actions counts a week from local midnight on Monday', async (t) => {
  const { task, report, run } = await setup(t)
  const item = await task()

  // 23:30 on Sunday 1 March and 00:30 on Monday 2 March in Ulaanbaatar.
  await report(item, { createdAt: at('2026-03-01T15:30:00Z'), comment: 'before' })
  await report(item, { createdAt: at('2026-03-01T16:30:00Z'), comment: 'after' })

  const result = await run('list_actions', WEEK)
  const earlier = await run('list_actions', { weekOf: '2026-03-01' })

  assert.deepStrictEqual(result.items.map((entry: any) => entry.comment), ['after'])
  assert.deepStrictEqual(earlier.items.map((entry: any) => entry.comment), ['before'])
})

test('list_actions leaves out other connections and entries the source no longer returns', async (t) => {
  const { scope, models, task, report, run } = await setup(t)
  const item = await task()
  const inWeek = at('2026-03-03T02:00:00Z')

  await report(item, { createdAt: inWeek, comment: 'ours' })
  await report(item, { createdAt: inWeek, comment: 'gone', missingSince: new Date() })
  await report(item, { createdAt: inWeek, comment: 'other connection', integrationId: new Types.ObjectId() })
  await report(item, { createdAt: inWeek, comment: 'other project', projectId: new Types.ObjectId() })

  const result = await run('list_actions', WEEK)

  assert.deepStrictEqual(result.items.map((entry: any) => entry.comment), ['ours'])
  assert.strictEqual(await models.Action.countDocuments({ orgId: scope.orgId }), 4)
})

test('list_actions says when the week holds more than it returned', async (t) => {
  const { task, report, run } = await setup(t)
  const item = await task()

  for (const hour of ['01', '02', '03']) {
    await report(item, { createdAt: at(`2026-03-03T${hour}:00:00Z`), comment: hour })
  }

  const result = await run('list_actions', { ...WEEK, limit: 2 })

  assert.strictEqual(result.total, 3)
  assert.strictEqual(result.truncated, true)
  assert.deepStrictEqual(result.items.map((entry: any) => entry.comment), ['01', '02'])
})

test('late work is marked as waiting on approval, from the earliest report nobody has decided on', async (t) => {
  const { app, scope, task, report } = await setup(t)
  const [waiting, decided, quiet, gone, elsewhere] = await Promise.all([task(), task(), task(), task(), task()])

  await report(waiting, { reviewState: 'pending', createdAt: at('2026-03-05T02:00:00Z') })
  await report(waiting, { reviewState: 'pending', createdAt: at('2026-03-03T02:00:00Z') })
  await report(decided, { reviewState: 'accepted' })
  await report(decided, { reviewState: 'rejected' })
  await report(gone, { reviewState: 'pending', missingSince: new Date() })
  await report(elsewhere, { reviewState: 'pending', integrationId: new Types.ObjectId() })

  const notes = await app.providers.allcall_pms.annotateTasks!(
    scope,
    [waiting, decided, quiet, gone, elsewhere].map((item) => item._id)
  )

  assert.deepStrictEqual([...notes.keys()], [waiting._id.toHexString()])
  const note = notes.get(waiting._id.toHexString())!
  assert.strictEqual(note.label.mn, 'Батлалт хүлээж байна')
  assert.strictEqual(note.since?.toISOString(), '2026-03-03T02:00:00.000Z')
})

test('a waiting report on a task that was not asked about is not returned', async (t) => {
  const { app, scope, task, report } = await setup(t)
  const [asked, other] = await Promise.all([task(), task()])
  await report(other, { reviewState: 'pending' })

  assert.strictEqual((await app.providers.allcall_pms.annotateTasks!(scope, [asked._id])).size, 0)
  assert.strictEqual((await app.providers.allcall_pms.annotateTasks!(scope, [])).size, 0)
})
