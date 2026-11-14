import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { metricsInWindow } from '../../../src/modules/metrics/metric-window'

const DAY_MS = 86_400_000

/**
 * The catalogue holds no flow metric today, so the average branch of the
 * reading rule has no live example to test against. Every other decision the
 * function makes is below.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.models.Project.create({
    orgId: admin.organization._id,
    name: '112 System'
  })

  const scope = { orgId: admin.organization._id, projectId: project._id }

  const base = new Date('2026-10-05T00:00:00Z')
  const day = (offset: number) => new Date(base.getTime() + offset * DAY_MS)

  const add = async (metricKey: string, offset: number, value: number) => {
    await app.models.MetricSnapshot.create({
      ...scope,
      metricKey,
      kind: 'level',
      unit: 'count',
      value,
      granularity: 'day',
      periodStart: day(offset),
      periodEnd: day(offset + 1),
      computedAt: day(offset),
      dimensionKey: ''
    })
  }

  return { app, scope, day, add }
}

test('a level is read where the window left it, not averaged across it', async (t) => {
  const { app, scope, day, add } = await setup(t)

  await add('tasks_overdue', 0, 10)
  await add('tasks_overdue', 1, 20)
  await add('tasks_overdue', 2, 30)

  const readings = await metricsInWindow(app.models.MetricSnapshot, scope, {
    from: day(0),
    to: day(3)
  })

  assert.strictEqual(readings.get('tasks_overdue')?.value, 30)
  assert.strictEqual(readings.get('tasks_overdue')?.samples, 3)
})

test('rows outside the window are left out of the reading', async (t) => {
  const { app, scope, day, add } = await setup(t)

  await add('tasks_overdue', -1, 99)
  await add('tasks_overdue', 0, 10)
  await add('tasks_overdue', 1, 20)
  await add('tasks_overdue', 2, 99)

  const readings = await metricsInWindow(app.models.MetricSnapshot, scope, {
    from: day(0),
    to: day(2)
  })

  assert.strictEqual(readings.get('tasks_overdue')?.value, 20)
  assert.strictEqual(readings.get('tasks_overdue')?.samples, 2)
})

test('a row written under a key the catalogue no longer has is not returned', async (t) => {
  const { app, scope, day, add } = await setup(t)

  await add('tasks_overdue', 0, 10)
  await add('approval_latency_hours', 0, 7)

  const readings = await metricsInWindow(app.models.MetricSnapshot, scope, {
    from: day(0),
    to: day(1)
  })

  assert.deepStrictEqual([...readings.keys()], ['tasks_overdue'])
})

test('without a window the newest row of all time stands for the metric', async (t) => {
  const { app, scope, day, add } = await setup(t)

  await add('tasks_overdue', 0, 10)
  await add('tasks_overdue', 40, 4)

  const readings = await metricsInWindow(app.models.MetricSnapshot, scope)
  const reading = readings.get('tasks_overdue')

  assert.strictEqual(reading?.value, 4)
  assert.strictEqual(reading?.periodStart.getTime(), day(40).getTime())
  assert.strictEqual(reading?.computedAt.getTime(), day(40).getTime())
})

test('another project\'s measurements are never part of the reading', async (t) => {
  const { app, scope, day, add } = await setup(t)

  await add('tasks_overdue', 0, 10)
  await app.models.MetricSnapshot.create({
    orgId: scope.orgId,
    projectId: new Types.ObjectId(),
    metricKey: 'tasks_overdue',
    kind: 'level',
    unit: 'count',
    value: 99,
    granularity: 'day',
    periodStart: day(0),
    periodEnd: day(1),
    computedAt: day(0),
    dimensionKey: ''
  })

  const readings = await metricsInWindow(app.models.MetricSnapshot, scope, {
    from: day(0),
    to: day(1)
  })

  assert.strictEqual(readings.get('tasks_overdue')?.value, 10)
  assert.strictEqual(readings.get('tasks_overdue')?.samples, 1)
})
