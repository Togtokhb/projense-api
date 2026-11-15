import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../helper'
import { weekBounds } from '../../src/shared/time'
import listTasks from '../../src/mcp/tools/list-tasks.tool'

const UB = 'Asia/Ulaanbaatar'
const DAY = 86_400_000

const thisWeek = weekBounds(new Date(), UB)
const lastWeek = weekBounds(new Date(thisWeek.start.getTime() - DAY / 2), UB)
const nextWeek = weekBounds(new Date(thisWeek.end.getTime() + DAY / 2), UB)

/** A date-only value as a sync stores it. */
const day = (key: string) => new Date(`${key}T00:00:00Z`)

/**
 * The tool reads the core's collection, so these fixtures write to it
 * directly: which provider collected the work, and how it decided the work
 * was finished, are tested where that happens.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const project = await app.models.Project.create({ orgId: admin.organization._id, name: '112 System' })

  const scope = {
    orgId: admin.organization._id,
    projectId: project._id,
    projectName: project.name,
    integrations: []
  }

  let sequence = 0
  const task = (fields: Record<string, unknown> = {}) => {
    sequence++
    return app.models.Task.create({
      orgId: scope.orgId,
      projectId: scope.projectId,
      integrationId: new Types.ObjectId(),
      source: { externalId: String(sequence), externalKey: `1.${sequence}` },
      type: 'task',
      title: `Task ${sequence}`,
      status: 'in_progress',
      isContainer: false,
      contentHash: 'h',
      firstSeenAt: new Date(),
      lastSeenAt: new Date(),
      lastChangedAt: new Date(),
      ...fields
    })
  }

  const run = (args: Record<string, unknown>) =>
    listTasks.run({ scope, models: app.models, timeZone: UB } as any, args) as Promise<any>

  return { app, scope, task, run }
}

test('completed lists the work finished during the reporting week, and how late it was', async (t) => {
  const { task, run } = await setup(t)
  const midLastWeek = new Date(lastWeek.start.getTime() + 2 * DAY)

  await task({ title: 'Late', status: 'done', dueDate: day(lastWeek.firstDay), completedAt: midLastWeek })

  // Finished this week, or the week before last: not last week's work.
  await task({ status: 'done', completedAt: new Date(thisWeek.start.getTime() + 60_000) })
  await task({ status: 'done', completedAt: new Date(lastWeek.start.getTime() - 60_000) })
  // Marked done with nothing to say when, so no week can claim it.
  await task({ status: 'done' })
  // Reopened: it carries a date no longer, and is not finished either.
  await task({ status: 'in_progress', completedAt: undefined })

  const result = await run({ view: 'completed' })

  assert.deepStrictEqual(result.period, { from: lastWeek.firstDay, to: lastWeek.lastDay })
  assert.deepStrictEqual(result.items.map((item: any) => item.title), ['Late'])
  assert.strictEqual(result.items[0].completedAt, midLastWeek.toISOString())
  assert.strictEqual(result.items[0].daysLate, 2)
})

test('weekOf reports on the week it names', async (t) => {
  const { task, run } = await setup(t)
  await task({
    title: 'September',
    status: 'done',
    dueDate: day('2026-08-08'),
    completedAt: new Date('2026-09-09T11:15:00Z')
  })

  const result = await run({ view: 'completed', weekOf: '2026-09-09' })

  assert.deepStrictEqual(result.period, { from: '2026-09-07', to: '2026-09-13' })
  assert.deepStrictEqual(result.items.map((item: any) => item.title), ['September'])
  assert.strictEqual(result.items[0].daysLate, 32)
})

test('due lists the unfinished work due in the week after the reporting week', async (t) => {
  const { task, run } = await setup(t)

  await task({ title: 'Monday', status: 'todo', dueDate: day(thisWeek.firstDay) })
  await task({ title: 'Sunday', dueDate: day(thisWeek.lastDay) })
  await task({ title: 'Next Monday', dueDate: day(nextWeek.firstDay) })
  await task({ title: 'Already done', status: 'done', dueDate: day(thisWeek.lastDay) })
  await task({ title: 'Heading', isContainer: true, dueDate: day(thisWeek.lastDay) })
  await task({ title: 'Gone', missingSince: new Date(), dueDate: day(thisWeek.lastDay) })

  const result = await run({ view: 'due' })

  assert.deepStrictEqual(result.period, { from: thisWeek.firstDay, to: thisWeek.lastDay })
  assert.deepStrictEqual(result.items.map((item: any) => item.title), ['Monday', 'Sunday'])
})

test('in_progress lists the work under way and says which is overdue', async (t) => {
  const { task, run } = await setup(t)

  await task({ title: 'Late', dueDate: day('2020-01-01'), progress: 90 })
  await task({ title: 'Under way', dueDate: day(nextWeek.lastDay) })
  await task({ title: 'Not started', status: 'todo' })
  await task({ title: 'Already done', status: 'done', dueDate: day('2020-01-01') })

  const result = await run({ view: 'in_progress' })

  assert.strictEqual(result.period, null)
  assert.deepStrictEqual(result.items.map((item: any) => [item.title, item.status, item.overdue]), [
    ['Late', 'in_progress', true],
    ['Under way', 'in_progress', false]
  ])
  assert.strictEqual(result.items[0].progress, 90)
})

test('a long list says it was cut short', async (t) => {
  const { task, run } = await setup(t)
  for (let i = 0; i < 4; i++) await task()

  const result = await run({ view: 'in_progress', limit: 3 })

  assert.strictEqual(result.total, 4)
  assert.strictEqual(result.items.length, 3)
  assert.strictEqual(result.truncated, true)
})

test("another project's work is not listed", async (t) => {
  const { scope, task, run } = await setup(t)
  await task({ title: 'Other project', projectId: new Types.ObjectId() })
  await task({ title: 'Other org', orgId: new Types.ObjectId(), projectId: scope.projectId })

  const result = await run({ view: 'in_progress' })

  assert.deepStrictEqual(result.items, [])
})

test('what one provider knows on its own is not in the answer', async (t) => {
  const { task, run } = await setup(t)
  await task({ title: 'Under way' })

  const result = await run({ view: 'in_progress' })

  // A phase and a waiting approval are AllCall's ideas, not every tracker's;
  // they are asked for through that provider's own tools.
  for (const field of ['stage', 'path', 'pendingApprovals']) {
    assert.ok(!(field in result.items[0]), `${field} should not be in a core answer`)
  }
})

test('overdue lists the unfinished work due before today, and by how many days', async (t) => {
  const { task, run } = await setup(t)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: UB })
  const daysAgo = (days: number) => new Date(day(today).getTime() - days * DAY)

  await task({ title: 'Long late', status: 'todo', dueDate: daysAgo(14), startDate: daysAgo(27) })
  await task({ title: 'Yesterday', dueDate: daysAgo(1) })
  await task({ title: 'Due today', dueDate: daysAgo(0) })
  await task({ title: 'Already done', status: 'done', dueDate: daysAgo(14) })
  await task({ title: 'Undated', status: 'todo' })

  const result = await run({ view: 'overdue' })

  assert.strictEqual(result.period, null)
  assert.strictEqual(result.total, 2)
  assert.deepStrictEqual(
    result.items.map((item: any) => [item.title, item.status, item.overdue, item.daysOverdue]),
    [
      ['Long late', 'todo', true, 14],
      ['Yesterday', 'in_progress', true, 1]
    ]
  )
  assert.strictEqual(result.items[0].startDate, daysAgo(27).toISOString().slice(0, 10))
})

test('planned lists the unfinished work whose dates overlap the plan week', async (t) => {
  const { task, run } = await setup(t)
  const dates = (startDate: string, dueDate: string) => ({ status: 'todo', startDate: day(startDate), dueDate: day(dueDate) })

  // A two-week sprint in its first week: nothing of it is due yet.
  await task({ title: 'Sprint', ...dates('2026-03-09', '2026-03-22') })
  await task({ title: 'Spans it', ...dates('2026-03-02', '2026-03-29') })
  await task({ title: 'Ends Monday', ...dates('2026-03-02', '2026-03-09') })
  await task({ title: 'Starts Sunday', ...dates('2026-03-15', '2026-03-20') })
  await task({ title: 'Due only', status: 'todo', dueDate: day('2026-03-11') })
  await task({ title: 'Start only', status: 'todo', startDate: day('2026-03-11') })

  await task({ title: 'Ended before', ...dates('2026-03-02', '2026-03-08') })
  await task({ title: 'Starts after', ...dates('2026-03-16', '2026-03-22') })
  await task({ title: 'Due later, no start', status: 'todo', dueDate: day('2026-03-20') })
  await task({ title: 'Started earlier, no end', status: 'todo', startDate: day('2026-03-02') })
  await task({ title: 'Already done', ...dates('2026-03-09', '2026-03-15'), status: 'done' })

  // Reporting on 2 to 8 March, so the plan week is 9 to 15 March.
  const result = await run({ view: 'planned', weekOf: '2026-03-04' })

  assert.deepStrictEqual(result.period, { from: '2026-03-09', to: '2026-03-15' })
  assert.deepStrictEqual(result.items.map((item: any) => item.title).sort(), [
    'Due only', 'Ends Monday', 'Spans it', 'Sprint', 'Start only', 'Starts Sunday'
  ])

  const sprint = result.items.find((item: any) => item.title === 'Sprint')
  assert.strictEqual(sprint.startDate, '2026-03-09')
  assert.strictEqual(sprint.dueDate, '2026-03-22')

  const due = await run({ view: 'due', weekOf: '2026-03-04' })
  assert.ok(!due.items.some((item: any) => item.title === 'Sprint'))
})

test('a task that is not overdue carries no daysOverdue', async (t) => {
  const { task, run } = await setup(t)
  await task({ title: 'Under way', dueDate: day(nextWeek.lastDay) })
  await task({ title: 'Late', dueDate: day('2020-01-01') })

  const result = await run({ view: 'in_progress' })
  const [late, underWay] = result.items

  assert.ok(late.daysOverdue > 0)
  assert.ok(!('daysOverdue' in underWay))
  assert.strictEqual(underWay.startDate, null)
})
