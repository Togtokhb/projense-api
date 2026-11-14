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
