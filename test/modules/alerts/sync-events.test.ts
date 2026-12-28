import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider, StubProvider } from '../../providers/allcall-pms/stub-server'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelMessage } from '../../../src/modules/mail/types'

/**
 * The end of the pipeline: a sync collects, measures, judges, notices — and
 * then tells someone. These check the last step against what was actually
 * stored, rather than against what each stage claimed.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub: StubProvider = await startStubProvider()
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: {
      name: '112 System',
      // Under way, which is what is reported on.
      status: 'active',
      startDate: '2026-08-01T00:00:00.000Z',
      targetDate: '2026-10-01T00:00:00.000Z'
    }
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

  const addRule = (payload: Record<string, unknown>) => app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: { recipients: { roles: ['admin'] }, ...payload }
  })

  /**
   * Half the work done at the end of the week before last, nine tenths on the
   * days since. Nothing is finished in the stub's project, so the next sync
   * writes today's progress as nothing at all: progress has gone backwards,
   * which is something for an alert to report. Averaged instead, the same two
   * weeks would read as a rise.
   */
  const seedFallingProgress = async () => {
    for (let day = 1; day <= 13; day++) {
      const periodStart = new Date(Date.now() - day * 86_400_000)
      await app.models.MetricSnapshot.create({
        orgId: admin.organization._id,
        projectId: new Types.ObjectId(projectId),
        metricKey: 'progress_ratio',
        kind: 'level',
        unit: 'ratio',
        value: day >= 7 ? 0.5 : 0.9,
        periodStart,
        periodEnd: new Date(periodStart.getTime() + 86_400_000),
        computedAt: periodStart
      })
    }
  }

  return { app, admin, stub, projectId, integrationId, sync, addRule, seedFallingProgress }
}

test('a finding that has just opened is reported once', async (t) => {
  const { app, admin, sync, addRule, seedFallingProgress } = await setup(t)
  await addRule({ trigger: 'insight_opened', condition: { minSeverity: 'medium' } })
  await seedFallingProgress()

  await sync()

  const first = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  const items = JSON.parse(first.payload).items
  assert.ok(items.length > 0, 'expected the fall in progress to be reported')
  assert.ok(items.every((item: any) => item.status === 'sent'))

  // The stub's data does not change, so the finding is the same one a day
  // older — and saying it again every half hour is what teaches people to
  // ignore the reports.
  await sync()
  const after = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  assert.strictEqual(JSON.parse(after.payload).items.length, items.length)
})

test('a first verdict is not reported as a change', async (t) => {
  const { app, admin, sync, addRule } = await setup(t)
  await addRule({ trigger: 'health_changed' })

  await sync()

  const res = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  const items = JSON.parse(res.payload).items

  // Going from "never measured" to a verdict is news about the data arriving,
  // not about the project.
  assert.strictEqual(items.filter((item: any) => item.subject.startsWith('health_changed')).length, 0)
})

test('a health change is reported with the reasons behind it', async (t) => {
  const { app, admin, sync, addRule, projectId } = await setup(t)
  await addRule({ trigger: 'health_changed' })
  await sync()

  const first = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })
  const before = JSON.parse(first.payload).status

  // Thresholds nothing can cross, so the next verdict is healthy — a change in
  // either direction is what this reports.
  await app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: {
      rules: [{ signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk: 10, critical: 20 }]
    }
  })
  await sync()

  const after = await app.inject({ url: `/api/projects/${projectId}/health`, headers: admin.headers })
  assert.notStrictEqual(JSON.parse(after.payload).status, before)

  const res = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  const change = JSON.parse(res.payload).items
    .find((item: any) => item.subject.startsWith('health_changed'))

  assert.ok(change, 'expected the change to be reported')
  // The verdict in a word, in the project's language, led by the project.
  assert.match(change.title, /^112 System — (Хэвийн|Эрсдэлтэй|Ноцтой) боллоо$/)
  // And the sentence underneath says which state it came from. Read from the
  // record rather than the listing, which does not carry the body.
  const stored = await app.models.AlertDelivery.findOne({ subject: change.subject })
  assert.match(stored!.messages!.mn!.body, /байснаа/)
  assert.deepStrictEqual(change.recipients, [
    (await app.models.User.findOne({ role: 'admin' }))!.email
  ])
})

test("the reasons behind a change are written in the project's language", async (t) => {
  const { app, admin, sync, addRule, projectId } = await setup(t)
  await addRule({ trigger: 'health_changed' })

  const setRules = (atRisk: number, critical: number) => app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: {
      rules: [{ signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk, critical }]
    }
  })

  // Thresholds nothing can cross, so the project settles at healthy. A first
  // verdict is not reported, so nothing goes out for this one.
  await setRules(10, 20)
  await sync()

  // Thresholds it does cross: the verdict moves, and the signal that moved it
  // is named in the message.
  await setRules(0.1, 0.25)
  await sync()

  const stored = await app.models.AlertDelivery
    .findOne({ subject: /^health_changed/ })
    .sort({ createdAt: -1 })

  assert.ok(stored, 'expected the change to be reported')
  // Until this, a Mongolian message carried English reason lines: the verdict
  // wrote them in one language and nothing could write them in the other.
  assert.match(stored!.messages!.mn!.body, /хугацаа хэтэрсэн/)
  assert.doesNotMatch(stored!.messages!.mn!.body, /past their due date/)
})

test('news about the work waits until somebody says the work is under way', async (t) => {
  const { app, projectId, sync, addRule } = await setup(t)
  await addRule({ trigger: 'health_changed' })
  await addRule({ trigger: 'insight_opened' })
  await app.models.Project.updateOne({ _id: projectId }, { status: 'completed' })

  await sync()

  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 0)
  // The verdict is still reached and the findings still raised; only the
  // telling waits, so a project picked up again has its record whole.
  assert.ok(await app.models.HealthEvaluation.countDocuments({ projectId }) > 0)
})

test('a failing connection is reported whatever the project is doing', async (t) => {
  const { app, admin, projectId, stub, sync, addRule } = await setup(t)
  await addRule({ trigger: 'integration_failed' })
  await app.models.Project.updateOne({ _id: projectId }, { status: 'planning' })

  await sync()
  await stub.close()
  await sync()

  // News about the connection, not about the work — and a project being set
  // up is when a broken connection matters most.
  const res = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  assert.ok(JSON.parse(res.payload).items.some((item: any) => item.subject === 'integration_failed'))
})

test('a failing connection is reported', async (t) => {
  const { app, admin, stub, sync, addRule } = await setup(t)
  await addRule({ trigger: 'integration_failed' })

  await sync()
  await stub.close()
  await sync()

  const res = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  const failure = JSON.parse(res.payload).items
    .find((item: any) => item.subject === 'integration_failed')

  assert.ok(failure, 'expected the failing connection to be reported')
  // Written in the project's language, which defaults to Mongolian, and led by
  // the project rather than by the product's name.
  assert.strictEqual(failure.title, '112 System — Холболт тасарсан')

  // Which connection, and what it means for the numbers, are in the body.
  const stored = await app.models.AlertDelivery.findOne({ subject: 'integration_failed' })
  assert.match(stored!.messages!.mn!.body, /112 Task API/)
  assert.match(stored!.messages!.mn!.body, /өмнөх байдлыг харуулна/)
})

test('alerts failing does not make the sync look failed', async (t) => {
  const { app, sync, addRule, seedFallingProgress } = await setup(t)
  await addRule({ trigger: 'insight_opened' })
  await seedFallingProgress()

  // Fails before any rule is examined, so the failure reaches the sync rather
  // than being handled per rule.
  const original = app.models.AlertRule.find
  app.models.AlertRule.find = () => { throw new Error('cannot read rules') }
  t.after(() => { app.models.AlertRule.find = original })

  const res = await sync()
  const body = JSON.parse(res.payload)

  // The data was collected and is correct; only the message did not go out.
  assert.strictEqual(body.status, 'success')
  assert.ok(body.warnings.some((warning: any) => warning.scope === 'notify'))
  assert.ok(await app.models.Task.countDocuments() > 0)
})

test('with no rules a sync sends nothing', async (t) => {
  const { app, sync } = await setup(t)

  await sync()

  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 0)
})

test('only a manager may change the rules', async (t) => {
  const { app } = await setup(t)
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const denied = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: viewer.headers,
    payload: { trigger: 'health_changed', recipients: { roles: ['admin'] } }
  })
  assert.strictEqual(denied.statusCode, 403)

  // Seeing what has been sent is open to everyone in the organization.
  assert.strictEqual(
    (await app.inject({ url: '/api/alerts/deliveries', headers: viewer.headers })).statusCode,
    200
  )
})

test('another organization sees neither the rules nor what was sent', async (t) => {
  const { app, admin, sync, addRule, seedFallingProgress } = await setup(t)
  await addRule({ trigger: 'insight_opened' })
  await seedFallingProgress()
  await sync()

  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  assert.strictEqual(
    JSON.parse((await app.inject({ url: '/api/alerts/rules', headers: outsider.headers })).payload).total,
    0
  )
  assert.strictEqual(
    JSON.parse((await app.inject({ url: '/api/alerts/deliveries', headers: outsider.headers })).payload).total,
    0
  )

  // And the organization that owns them still sees them.
  assert.ok(
    JSON.parse((await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })).payload).total > 0
  )
})

test('a sync run by hand on an archived project tells nobody', async (t) => {
  const { app, admin, projectId, sync, addRule, seedFallingProgress } = await setup(t)
  await addRule({ trigger: 'insight_opened', condition: { minSeverity: 'medium' } })
  // Something that would be reported, were the project still watched.
  await seedFallingProgress()

  await app.inject({ url: `/api/projects/${projectId}/archive`, method: 'POST', headers: admin.headers })

  // Still allowed: refreshing a closed project's final figures is a fair thing
  // to want. The scheduler no longer reaches it, but a person can.
  const res = await sync()
  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.payload).status, 'success')

  // The work was collected and measured.
  assert.ok(await app.models.Task.countDocuments({}) > 0)

  // Nobody was told. A closed project sending "health is now critical" is the
  // kind of message that teaches people to ignore the rest.
  const deliveries = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  assert.strictEqual(JSON.parse(deliveries.payload).items.length, 0)
})

/** What each reader was actually handed. */
function watchSending (t: any): ChannelMessage[] {
  const original = CHANNELS.log.send
  const sent: ChannelMessage[] = []
  CHANNELS.log.send = async (message: ChannelMessage) => { sent.push(message) }
  t.after(() => { CHANNELS.log.send = original })
  return sent
}

/** A second administrator, who reads English. */
async function englishColleague (app: any, admin: any) {
  return app.models.User.create({
    orgId: admin.organization._id,
    email: 'english-admin@alpha.mn',
    name: 'English admin',
    role: 'admin',
    language: 'en'
  })
}

test('a failing connection reaches each reader in their own language', async (t) => {
  const { app, admin, stub, sync, addRule } = await setup(t)
  await englishColleague(app, admin)
  await addRule({ trigger: 'integration_failed' })

  await sync()
  await stub.close()
  const sent = watchSending(t)
  await sync()

  const toMongolian = sent.find((message) => message.to.includes(admin.user.email))!
  const toEnglish = sent.find((message) => message.to.includes('english-admin@alpha.mn'))!

  assert.deepStrictEqual(toMongolian.to, [admin.user.email])
  assert.strictEqual(toMongolian.subject, '112 System — Холболт тасарсан')
  assert.match(toMongolian.text, /өмнөх байдлыг харуулна/)

  assert.deepStrictEqual(toEnglish.to, ['english-admin@alpha.mn'])
  assert.strictEqual(toEnglish.subject, '112 System — Connection is failing')
  assert.match(toEnglish.text, /112 Task API/)
  assert.match(toEnglish.text, /describe what was true before/)
})

test('a health change reaches each reader in their own language, reasons included', async (t) => {
  const { app, admin, sync, addRule, projectId } = await setup(t)
  await englishColleague(app, admin)
  await addRule({ trigger: 'health_changed' })

  const setRules = (atRisk: number, critical: number) => app.inject({
    url: `/api/projects/${projectId}/health-rules`,
    method: 'PUT',
    headers: admin.headers,
    payload: {
      rules: [{ signal: 'overdue', metricKey: 'overdue_ratio', op: '>', atRisk, critical }]
    }
  })

  await setRules(10, 20)
  await sync()

  const sent = watchSending(t)
  await setRules(0.1, 0.25)
  await sync()

  const toMongolian = sent.find((message) => message.to.includes(admin.user.email))!
  const toEnglish = sent.find((message) => message.to.includes('english-admin@alpha.mn'))!
  assert.ok(toMongolian && toEnglish, 'expected the change to reach both readers')

  assert.match(toMongolian.subject, /^112 System — (Хэвийн|Эрсдэлтэй|Ноцтой) боллоо$/)
  assert.match(toMongolian.text, /байснаа/)
  assert.match(toMongolian.text, /хугацаа хэтэрсэн/)
  assert.doesNotMatch(toMongolian.text, /past their due date/)

  assert.doesNotMatch(toEnglish.subject, /боллоо/)
  assert.match(toEnglish.text, /moved from/)
  assert.match(toEnglish.text, /past their due date/)
  assert.doesNotMatch(toEnglish.text, /хугацаа хэтэрсэн/)
})
