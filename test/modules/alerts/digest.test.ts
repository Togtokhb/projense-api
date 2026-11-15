import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, connectLlm, resetDatabase, signIn } from '../../helper'
import { ScriptedChatModel, Turn } from '../ai-summaries/fake-model'
import { setChatModelFactory } from '../../../src/modules/llms/resolve'
import { startStubProvider, StubProvider } from '../../providers/allcall-pms/stub-server'
import { allcall } from '../../providers/allcall-pms/models'
import { dueDigests, sendDigest } from '../../../src/modules/alerts/digest.service'
import { dayBounds, localDateKey, reportWeeks, weekBounds } from '../../../src/shared/time'
import { retryFailedDeliveries } from '../../../src/modules/alerts/dispatcher.service'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelConfig, ChannelMessage } from '../../../src/modules/mail/types'
import { retryDelayMs } from '../../../src/shared/retry'

/** The local day of the week right now, in the deployment's zone. */
function dayOfWeekNow (app: any): number {
  const key = localDateKey(new Date(), app.config.TIMEZONE)
  return new Date(`${key}T00:00:00Z`).getUTCDay()
}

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

  const sync = () => app.inject({
    url: `/api/integrations/${JSON.parse(integration.payload).id}/sync`,
    method: 'POST',
    headers: admin.headers
  })

  // Sunday, so a report is due on whatever day a test happens to run unless it
  // asks for a particular one.
  const addRule = (condition: Record<string, unknown> = {}) =>
    app.models.AlertRule.create({
      orgId: admin.organization._id,
      trigger: 'digest',
      condition: { dayOfWeek: dayOfWeekNow(app), hourLocal: 0, ...condition },
      channel: 'log',
      recipients: { roles: ['admin'], userIds: [] },
      enabled: true
    })

  /**
   * Monday morning of the week after this one, which is when a report on the
   * week the fixtures measure into goes out. The reporting period is the last
   * complete week, so a report sent today would be about the week before the
   * one the sync just wrote into.
   */
  const sendAt = new Date(weekBounds(new Date(), app.config.TIMEZONE).end.getTime() + 9 * 3_600_000)

  return { app, admin, projectId, sync, addRule, sendAt }
}

test('the weekly report carries what the rest of the product says', async (t) => {
  const { app, admin, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  const { sent } = await sendDigest(app, rule, sendAt)
  assert.strictEqual(sent, 1)

  const delivery = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })
  assert.ok(delivery)
  assert.deepStrictEqual(delivery!.recipients, [admin.user.email])
  assert.match(delivery!.title, /112 System/)

  // The figures in the report are the stored ones, so a reader who opens the
  // project afterwards sees the same numbers.
  const overdue = await app.models.MetricSnapshot.findOne({ metricKey: 'tasks_overdue' })
  assert.match(delivery!.body, new RegExp(String(Math.round(overdue!.value))))
})

test('the report covers the last complete week, not the days since', async (t) => {
  const { app, projectId, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  // A measurement from the Monday the report goes out. It belongs to the week
  // being opened, not the one being closed, so the report must not read it —
  // and the arrow beside the figure must not be drawn from it either.
  const monday = await app.models.MetricSnapshot.findOne({ projectId, metricKey: 'tasks_overdue' })
  await app.models.MetricSnapshot.create({
    ...monday!.toObject(),
    _id: undefined,
    value: 99,
    periodStart: dayBounds(sendAt, app.config.TIMEZONE).start,
    periodEnd: dayBounds(sendAt, app.config.TIMEZONE).end
  })

  await sendDigest(app, rule, sendAt)

  const delivery = await app.models.AlertDelivery.findOne({ subject: `digest:${projectId}` })
  const week = reportWeeks(sendAt, app.config.TIMEZONE).reporting

  assert.ok(delivery!.body.includes(`${week.firstDay} — ${week.lastDay}`), delivery!.body)
  // Matched against the line that would carry it rather than the whole body:
  // the project's link holds a random id, and "99" turns up in one often
  // enough to pass or fail this by luck.
  assert.doesNotMatch(delivery!.body, /Хугацаа хэтэрсэн ажил: 99/)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments({ periodKey: week.firstDay }), 1)
})

test('one report per project per week, however often the tick runs', async (t) => {
  const { app, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  assert.strictEqual((await sendDigest(app, rule, sendAt)).sent, 1)
  assert.strictEqual((await sendDigest(app, rule, sendAt)).sent, 0)
  assert.strictEqual((await sendDigest(app, rule, sendAt)).sent, 0)

  assert.strictEqual(await app.models.AlertDelivery.countDocuments({ subject: /^digest:/ }), 1)
})

test('a project that has not begun, or has finished, gets no report', async (t) => {
  const { app, projectId, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  for (const status of ['planning', 'completed']) {
    await app.models.Project.updateOne({ _id: projectId }, { status })
    await app.models.AlertDelivery.deleteMany({})

    assert.strictEqual((await sendDigest(app, rule, sendAt)).sent, 0, status)
  }
})

test('syncing carries on for a project nobody is reporting on', async (t) => {
  const { app, projectId, sync } = await setup(t)
  await app.models.Project.updateOne({ _id: projectId }, { status: 'completed' })

  await sync()

  // The report is what stops, not the record: a project picked up again
  // months later has the weeks in between, rather than a hole.
  assert.ok(await app.models.MetricSnapshot.countDocuments({ projectId }) > 0)
})

test('a project with nothing connected is left out', async (t) => {
  const { app, admin, addRule, sendAt } = await setup(t)
  // Nothing to refresh, so nothing has gone quiet. A page of empty numbers
  // teaches people to stop opening these, and so does a warning about a
  // source that was never set up.
  const other = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'Untouched', status: 'active' }
  })
  const otherId = JSON.parse(other.payload).id
  const rule = await addRule()

  await sendDigest(app, rule, sendAt)

  assert.strictEqual(
    await app.models.AlertDelivery.countDocuments({ subject: `digest:${otherId}` }),
    0
  )
})

test('a week with no figures says why rather than going silent', async (t) => {
  const { app, projectId, sync, addRule } = await setup(t)
  await sync()
  const rule = await addRule()

  // Two weeks on, the week being reported holds nothing: the figures from the
  // sync are behind it, and none have arrived since.
  const later = new Date(Date.now() + 15 * 86_400_000)
  const { sent } = await sendDigest(app, rule, later)

  assert.strictEqual(sent, 1)

  const delivery = await app.models.AlertDelivery.findOne({ subject: `digest:${projectId}` })
  assert.match(delivery!.title, /Өгөгдөл ирэхгүй байна/)
  assert.match(delivery!.body, /15 хоногийн өмнө/)
  // The report's own sections are the thing that is missing, so none of them
  // may appear: a verdict beside that sentence reads as the state today.
  assert.doesNotMatch(delivery!.body, /Төслийн байдал|Гол үзүүлэлт/)
})

test('a connection that was switched off is not reported as gone quiet', async (t) => {
  const { app, projectId, sync, addRule } = await setup(t)
  await sync()
  await app.models.Integration.updateOne({ projectId }, { status: 'disabled' })
  const rule = await addRule()

  // Stopping on purpose is a decision already taken; repeating it every week
  // is the noise this product exists to avoid.
  const later = new Date(Date.now() + 15 * 86_400_000)
  assert.strictEqual((await sendDigest(app, rule, later)).sent, 0)
})

test('a connection that has never been read says so in its own words', async (t) => {
  const { app, projectId, addRule, sendAt } = await setup(t)
  const rule = await addRule()

  await sendDigest(app, rule, sendAt)

  const delivery = await app.models.AlertDelivery.findOne({ subject: `digest:${projectId}` })
  assert.match(delivery!.body, /нэг ч удаа өгөгдөл татагдаагүй/)
})

test('an unverified summary still reaches the report', async (t) => {
  const { app, admin, projectId, sync, addRule, sendAt } = await setup(t)
  await sync()

  await app.models.AiSummary.create({
    orgId: admin.organization._id,
    projectId,
    headline: 'Invented headline',
    summary: 'A figure nobody measured.',
    drivers: [],
    severity: 'attention',
    language: 'mn',
    provider: 'claude',
    model: 'claude-sonnet-5',
    toolCalls: [],
    // Its numbers could not be matched against stored measurements.
    validated: false,
    rejected: [{ metricKey: 'tasks_overdue', to: 40, reason: 'value_not_measured' }],
    periodDays: 7,
    generatedAt: new Date()
  })

  const rule = await addRule()
  await sendDigest(app, rule, sendAt)

  const delivery = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })
  // Dropped silently, it left the reader believing no summary had been written
  // at all — and this report is read by people who read its opening paragraph
  // and little else.
  assert.ok(delivery!.body.includes('A figure nobody measured.'))
})

test('a rule bound to one project reports only that one', async (t) => {
  const { app, projectId, sync, addRule, sendAt } = await setup(t)
  await sync()

  const rule = await addRule()
  await app.models.AlertRule.updateOne({ _id: rule._id }, { projectId })
  const bound = (await app.models.AlertRule.findById(rule._id))!

  await sendDigest(app, bound, sendAt)

  const deliveries = await app.models.AlertDelivery.find({ subject: /^digest:/ })
  assert.strictEqual(deliveries.length, 1)
  assert.strictEqual(deliveries[0].projectId!.toHexString(), projectId)
})

test('a report is due only on its day and after its hour', async (t) => {
  const { app, addRule } = await setup(t)
  // Mondays at 08:00 local.
  await addRule({ dayOfWeek: 1, hourLocal: 8 })

  // 2026-09-07 is a Monday. 06:00 UTC is 14:00 in Ulaanbaatar.
  const monday = new Date('2026-09-07T06:00:00Z')
  const mondayEarly = new Date('2026-09-06T22:00:00Z')   // 06:00 local Monday
  const tuesday = new Date('2026-09-08T06:00:00Z')

  assert.strictEqual((await dueDigests(app, monday)).length, 1)
  // Before the hour, and on the wrong day.
  assert.strictEqual((await dueDigests(app, mondayEarly)).length, 0)
  assert.strictEqual((await dueDigests(app, tuesday)).length, 0)
})

test('a disabled rule is never due', async (t) => {
  const { app, addRule } = await setup(t)
  const rule = await addRule()
  await app.models.AlertRule.updateOne({ _id: rule._id }, { enabled: false })

  assert.strictEqual((await dueDigests(app)).length, 0)
})

test('a report reaches only its own organization', async (t) => {
  const { app, sync, addRule, sendAt } = await setup(t)
  await sync()
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })
  const rule = await addRule()

  await sendDigest(app, rule, sendAt)

  const delivery = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })
  assert.ok(!delivery!.recipients.includes(outsider.user.email))
})

/**
 * The same project, with a model connected to it.
 *
 * Each test installs its own scripted answer, because what the model says is
 * the thing under test — a truthful answer, an invented figure, a failure.
 */
async function setupWithModel (t: any) {
  const base = await setup(t)
  await base.sync()

  const llm = await connectLlm(base.app, base.admin.organization._id)
  await base.app.models.Project.updateOne({ _id: base.projectId }, { llmId: llm._id })
  await base.app.models.AiSummary.deleteMany({})

  t.after(() => setChatModelFactory(undefined))

  /** Installs a model and returns it, so its calls can be counted. */
  const useModel = (turns: Turn[]) => {
    const fake = new ScriptedChatModel(turns)
    setChatModelFactory(() => fake as never)
    return fake
  }

  return { ...base, llm, useModel }
}

/** A scripted answer citing a metric the sync really measured. */
async function truthfulTurn (app: any, projectId: string): Promise<Turn> {
  const measured = await app.models.MetricSnapshot
    .findOne({ projectId, metricKey: 'pending_actions' })
    .sort({ periodStart: -1 })

  return {
    final: {
      headline: 'Батлалт хүлээж буй шинэчлэлт байна',
      summary: 'Саатал батлалтын шатанд байна, ажил өөрөө удаашраагүй.',
      severity: 'attention',
      drivers: [{
        metricKey: 'pending_actions',
        to: measured?.value ?? 0,
        note: 'waiting for a decision'
      }]
    }
  }
}

test('the report carries a summary written for it', async (t) => {
  const { app, projectId, addRule, useModel, sendAt } = await setupWithModel(t)
  const rule = await addRule()

  useModel([await truthfulTurn(app, projectId)])

  await sendDigest(app, rule, sendAt)

  // Written during the send: nobody had generated one beforehand.
  const stored = await app.models.AiSummary.findOne({ projectId })
  assert.ok(stored, 'expected a summary to be generated for the report')
  assert.strictEqual(stored!.validated, true)
  assert.strictEqual(stored!.periodDays, 7)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.match(delivery.body, /Саатал батлалтын шатанд байна/)
})

test('a second tick that day neither sends nor pays again', async (t) => {
  const { app, projectId, addRule, useModel, sendAt } = await setupWithModel(t)
  const rule = await addRule()

  const fake = useModel([await truthfulTurn(app, projectId)])

  await sendDigest(app, rule, sendAt)
  const callsAfterFirst = fake.invocations.length
  assert.ok(callsAfterFirst > 0, 'expected the model to be asked once')

  // The scheduler offers this rule again every minute until midnight. Asking
  // the model each time would charge for one report many times over.
  const { sent } = await sendDigest(app, rule, sendAt)

  assert.strictEqual(sent, 0)
  assert.strictEqual(fake.invocations.length, callsAfterFirst)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 1)
  assert.strictEqual(await app.models.AiSummary.countDocuments({ projectId }), 1)
})

test('a summary written by hand this morning is reused, not rewritten', async (t) => {
  const { app, projectId, llm, addRule, useModel, sendAt } = await setupWithModel(t)
  const rule = await addRule()

  const project = await app.models.Project.findById(projectId)
  await app.models.AiSummary.create({
    orgId: project!.orgId,
    projectId,
    headline: 'Гараар бичсэн дүгнэлт',
    summary: 'Өнөө өглөө хүн дуудсан.',
    drivers: [],
    severity: 'neutral',
    language: 'mn',
    provider: 'claude',
    model: 'claude-sonnet-5',
    llmId: llm._id,
    toolCalls: [],
    validated: true,
    periodDays: 7,
    generatedAt: sendAt
  })

  const fake = useModel([])

  await sendDigest(app, rule, sendAt)

  // It describes the same day's data, so a second one would cost money to say
  // the same thing.
  assert.strictEqual(fake.invocations.length, 0)
  assert.strictEqual(await app.models.AiSummary.countDocuments({ projectId }), 1)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.match(delivery.body, /Өнөө өглөө хүн дуудсан/)
})

test("today's unverified summary is not paid for twice", async (t) => {
  const { app, projectId, llm, addRule, useModel, sendAt } = await setupWithModel(t)
  const rule = await addRule()

  const project = await app.models.Project.findById(projectId)
  await app.models.AiSummary.create({
    orgId: project!.orgId,
    projectId,
    headline: 'Баталгаажаагүй дүгнэлт',
    summary: 'Тоо нь тулгагдсангүй.',
    drivers: [],
    severity: 'attention',
    language: 'mn',
    provider: 'claude',
    model: 'claude-sonnet-5',
    llmId: llm._id,
    toolCalls: [],
    validated: false,
    rejected: [{ metricKey: 'tasks_overdue', to: 40, reason: 'value_not_measured' }],
    periodDays: 7,
    generatedAt: sendAt
  })

  const fake = useModel([])

  await sendDigest(app, rule, sendAt)

  // Asking again would pay the model to produce the same answer from the same
  // measurements. It is shown either way now, so there is nothing to retry for.
  assert.strictEqual(fake.invocations.length, 0)
  assert.strictEqual(await app.models.AiSummary.countDocuments({ projectId }), 1)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.match(delivery.body, /Тоо нь тулгагдсангүй/)
})

test('a project with no model still gets its report', async (t) => {
  const { app, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  // No llmId on the project: the ordinary case, not a fault. The
  // rest of Projense has to work without a model connected at all.
  const { sent } = await sendDigest(app, rule, sendAt)

  assert.strictEqual(sent, 1)
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.match(delivery.body, /112 System/)
})

test('a model that fails does not take the report with it', async (t) => {
  const { app, projectId, addRule, sendAt } = await setupWithModel(t)
  const rule = await addRule()

  setChatModelFactory(() => { throw new Error('the provider is unreachable') })

  const { sent } = await sendDigest(app, rule, sendAt)

  // The health verdict, the numbers and the findings are what the reader came
  // for; the summary is the part that can be missing.
  assert.strictEqual(sent, 1)
  assert.strictEqual(await app.models.AiSummary.countDocuments({ projectId }), 0)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.match(delivery.body, /112 System/)
})

test('a summary whose numbers cannot be verified is still sent', async (t) => {
  const { app, projectId, addRule, useModel, sendAt } = await setupWithModel(t)
  const rule = await addRule()

  useModel([{
    final: {
      headline: 'Зохиосон тоо',
      summary: 'Батлалтын хугацаа 999 цаг болжээ.',
      severity: 'attention',
      drivers: [{ metricKey: 'approval_latency_hours', to: 999, note: 'invented' }]
    }
  }])

  await sendDigest(app, rule, sendAt)

  const stored = await app.models.AiSummary.findOne({ projectId })
  assert.strictEqual(stored!.validated, false)
  assert.deepStrictEqual(
    stored!.rejected.map((item: { metricKey: string }) => item.metricKey),
    ['approval_latency_hours']
  )

  // It goes out. Which of its figures held is recorded on the summary and
  // shown in the interface, not spelled out in the report.
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.match(delivery.body, /999 цаг болжээ/)
})

test('a report the mail service refused is sent again, not lost', async (t) => {
  const { app, projectId, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  const original = CHANNELS.log.send
  let fail = true
  CHANNELS.log.send = async (message: ChannelMessage, config: ChannelConfig) => {
    if (fail) { fail = false; throw new Error('the mail service said no') }
    return original(message, config)
  }
  t.after(() => { CHANNELS.log.send = original })

  await sendDigest(app, rule, sendAt)

  // The row exists, which is what used to end it: the guard that stops a
  // report repeating saw the failed row and skipped every later tick, so a
  // minute of trouble at the mail service cost the week's report for good.
  const failed = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })
  assert.strictEqual(failed!.status, 'failed')

  const later = new Date(sendAt.getTime() + retryDelayMs(1)! + 1000)
  const outcome = await retryFailedDeliveries(app, later)

  assert.strictEqual(outcome.sent, 1)

  const sent = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })
  assert.strictEqual(sent!.status, 'sent')
  // Sent from the row, so the week's figures were not read again and the model
  // was not paid again.
  assert.strictEqual(await app.models.AiSummary.countDocuments({ projectId }), 0)
  assert.ok(sent!.body.includes('112 System') || sent!.title.includes('112 System'))
})

test('a report rule is refused without the day it goes out on', async (t) => {
  const { app, admin } = await setup(t)

  const refused = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: {
      trigger: 'digest',
      channel: 'log',
      condition: { hourLocal: 8 },
      recipients: { roles: ['admin'] }
    }
  })

  // Without a day the rule matches every morning, and each send writes a
  // summary with the organization's own model.
  assert.strictEqual(refused.statusCode, 400)
  assert.match(JSON.parse(refused.payload).message, /day of the week/)

  const accepted = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: {
      trigger: 'digest',
      channel: 'log',
      condition: { dayOfWeek: 1, hourLocal: 8 },
      recipients: { roles: ['admin'] }
    }
  })
  assert.strictEqual(accepted.statusCode, 201)

  // Other triggers are unaffected: they answer an event, not a calendar.
  const insightRule = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: { trigger: 'insight_opened', channel: 'log', recipients: { roles: ['admin'] } }
  })
  assert.strictEqual(insightRule.statusCode, 201)
})

test('a rule turned into a report needs a day too', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: { trigger: 'insight_opened', channel: 'log', recipients: { roles: ['admin'] } }
  })

  // The check reads what the rule will be, not what was sent: changing the
  // trigger alone would otherwise leave a report with no day.
  const changed = await app.inject({
    url: `/api/alerts/rules/${JSON.parse(created.payload).id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { trigger: 'digest' }
  })

  assert.strictEqual(changed.statusCode, 400)
  // Named, because refusing this for the wrong reason is how a partial edit
  // came to be rejected for naming nobody.
  assert.match(JSON.parse(changed.payload).message, /day of the week/)
})

test('switching a rule off does not ask for its recipients again', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: {
      trigger: 'digest',
      channel: 'log',
      condition: { dayOfWeek: 1, hourLocal: 8 },
      recipients: { roles: ['admin'] }
    }
  })
  assert.strictEqual(created.statusCode, 201)
  const id = JSON.parse(created.payload).id

  // The only thing being changed is the switch. Nobody is being changed, so
  // nobody is named — which is not the same as reaching nobody.
  const off = await app.inject({
    url: `/api/alerts/rules/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { enabled: false }
  })
  assert.strictEqual(off.statusCode, 200)
  assert.strictEqual(JSON.parse(off.payload).enabled, false)
  // Its recipients survived the edit.
  assert.deepStrictEqual(JSON.parse(off.payload).recipients.roles, ['admin'])

  const on = await app.inject({
    url: `/api/alerts/rules/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { enabled: true }
  })
  assert.strictEqual(on.statusCode, 200)
  assert.strictEqual(JSON.parse(on.payload).enabled, true)
})

test('emptying the recipients on purpose is still refused', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: { trigger: 'insight_opened', channel: 'log', recipients: { roles: ['admin'] } }
  })
  const id = JSON.parse(created.payload).id

  // Sent, and empty. That is a rule that would reach nobody, unlike an edit
  // that simply did not mention them.
  const res = await app.inject({
    url: `/api/alerts/rules/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { recipients: { roles: [], userIds: [], recipientIds: [] } }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /at least one role/)
})

test('a new rule still has to reach somebody', async (t) => {
  const { app, admin } = await setup(t)

  const res = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: { trigger: 'insight_opened', channel: 'log', recipients: { roles: [] } }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /at least one role/)
})

test('a rule written before the day was required is not sent', async (t) => {
  const { app, admin } = await setup(t)

  // Inserted underneath the API, as an older rule would already be stored.
  await app.models.AlertRule.create({
    orgId: admin.organization._id,
    trigger: 'digest',
    condition: { hourLocal: 0 },
    channel: 'log',
    recipients: { roles: ['admin'], userIds: [], recipientIds: [] },
    enabled: true
  })

  // Sending it every day would be the wrong repair, and an expensive one.
  assert.strictEqual((await dueDigests(app)).length, 0)
})

test('a report can be timed to the minute, like a sync', async (t) => {
  const { app, addRule } = await setup(t)
  // Mondays at 08:30 local.
  await addRule({ dayOfWeek: 1, hourLocal: 8, minuteLocal: 30 })

  // 2026-09-07 is a Monday. Ulaanbaatar is eight hours ahead of UTC.
  const justBefore = new Date('2026-09-07T00:29:00Z')  // 08:29 local
  const onTime = new Date('2026-09-07T00:30:00Z')      // 08:30 local

  assert.strictEqual((await dueDigests(app, justBefore)).length, 0)
  assert.strictEqual((await dueDigests(app, onTime)).length, 1)
})

test('a rule with no minute behaves as it always did', async (t) => {
  const { app, addRule } = await setup(t)
  await addRule({ dayOfWeek: 1, hourLocal: 8 })

  const onTheHour = new Date('2026-09-07T00:00:00Z')
  const before = new Date('2026-09-06T23:59:00Z')

  assert.strictEqual((await dueDigests(app, onTheHour)).length, 1)
  assert.strictEqual((await dueDigests(app, before)).length, 0)
})

test('one call builds only as many reports as it was given room for', async (t) => {
  const { app, admin, sync, addRule, sendAt } = await setup(t)
  await sync()

  // Two more projects with measurements of their own.
  const measured = await app.models.MetricSnapshot.find({}).limit(20)
  for (const name of ['Second system', 'Third system']) {
    const project = await app.models.Project.create({ orgId: admin.organization._id, name, status: 'active' })
    await app.models.MetricSnapshot.insertMany(measured.map((snapshot: any) => ({
      ...snapshot.toObject(),
      _id: undefined,
      projectId: project._id
    })))
  }

  const rule = await addRule()

  // Each report reads a week of measurements and, with a model connected,
  // waits on it. Holding the tick for all of them would delay that day's syncs.
  const first = await sendDigest(app, rule, sendAt, 2)
  assert.strictEqual(first.worked, 2)
  assert.strictEqual(first.sent, 2)

  // The rest are picked up by the next tick: a report stays due all day.
  const second = await sendDigest(app, rule, sendAt, 2)
  assert.strictEqual(second.worked, 1)
  assert.strictEqual(second.sent, 1)

  const third = await sendDigest(app, rule, sendAt, 2)
  assert.strictEqual(third.worked, 0)
})

test('a project with nothing measured never reaches the model', async (t) => {
  const { app, admin, projectId, addRule, useModel, sendAt } = await setupWithModel(t)

  // A second project in the same organization, with no measurements at all.
  await app.models.Project.create({ orgId: admin.organization._id, name: 'Empty system' })

  const rule = await addRule()
  const fake = useModel([await truthfulTurn(app, projectId)])

  const { sent } = await sendDigest(app, rule, sendAt)

  // Only the measured project has anything to report, and only it was worth
  // paying a model for.
  assert.strictEqual(sent, 1)
  assert.strictEqual(await app.models.AiSummary.countDocuments(), 1)
  assert.ok(fake.invocations.length > 0)
})

test('the report states the figure the rest of the product states', async (t) => {
  const { app, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  await app.models.MetricSnapshot.updateOne(
    { metricKey: 'progress_ratio' },
    { $set: { value: 0.14 } }
  )

  assert.strictEqual((await sendDigest(app, rule, sendAt)).sent, 1)

  const delivery = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })
  // The same number the portfolio shows. A reader with both open must not find
  // two different figures under the same word.
  assert.match(delivery!.body, /14%/)
})

test('the report says where a figure stands, not what it averaged', async (t) => {
  const { app, admin, projectId, sync, sendAt } = await setup(t)
  await sync()
  const rule = await addRuleFor(app, admin)

  const scope = {
    orgId: admin.organization._id,
    projectId: new (require('mongoose').Types.ObjectId)(projectId)
  }

  // Two days inside the week being reported on. Counted from its Monday
  // rather than back from today: on a Monday, "yesterday" is last week, and
  // the figures would fall outside the window this report reads.
  const week = reportWeeks(sendAt, app.config.TIMEZONE, {}).reporting
  const day = (offset: number) => new Date(week.start.getTime() + offset * 86_400_000)
  await app.models.MetricSnapshot.deleteMany({ metricKey: 'progress_ratio' })
  for (const [offset, value] of [[1, 0.10], [2, 0.14]] as [number, number][]) {
    await app.models.MetricSnapshot.create({
      ...scope,
      metricKey: 'progress_ratio',
      kind: 'level',
      unit: 'ratio',
      value,
      granularity: 'day',
      periodStart: day(offset),
      periodEnd: day(offset + 1),
      computedAt: day(offset),
      dimensionKey: ''
    })
  }

  await sendDigest(app, rule, sendAt)
  const delivery = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })

  // Fourteen, where it ended the week. The average of the two is twelve, which
  // is neither where the week started nor where it finished — and the line is
  // labelled "progress", not "average progress".
  assert.match(delivery!.body, /14%/)
  assert.doesNotMatch(delivery!.body, /12%/)
})

async function addRuleFor (app: any, admin: any) {
  return app.models.AlertRule.create({
    orgId: admin.organization._id,
    trigger: 'digest',
    condition: { dayOfWeek: dayOfWeekNow(app), hourLocal: 0, minuteLocal: 0 },
    channel: 'log',
    recipients: { roles: ['admin'], userIds: [], recipientIds: [] },
    enabled: true
  })
}

test('the question asked every minute reads an index, not the collection', async (t) => {
  const { app, addRule } = await setup(t)
  await addRule({ dayOfWeek: 1, hourLocal: 8 })

  const plan = await app.models.AlertRule
    .find({ trigger: 'digest', enabled: true, 'condition.dayOfWeek': 3 })
    .explain('executionStats')

  // Asked once a minute for every organization at once, so it must not grow
  // with the number of rules that exist. Six days in seven it should find
  // nothing and read nothing to find that out.
  const winning = plan.queryPlanner.winningPlan
  const stage = winning.inputStage?.stage ?? winning.stage
  assert.strictEqual(stage, 'IXSCAN', `the plan was ${JSON.stringify(winning)}`)
  assert.strictEqual(plan.executionStats.totalDocsExamined, 0)
})

test('a rule stored without a day never loads, rather than being filtered out', async (t) => {
  const { app, addRule } = await setup(t)
  await addRule({ dayOfWeek: 1, hourLocal: 8 })

  // The API refuses this on the way in, both when a rule is created and when
  // one is edited, so it can only arrive by a hand written straight into the
  // database. The day being matched there means it simply never comes back.
  await app.models.AlertRule.collection.updateOne(
    { trigger: 'digest' },
    { $unset: { 'condition.dayOfWeek': '' } }
  )

  const monday = new Date('2026-09-07T06:00:00Z')
  assert.deepStrictEqual(await dueDigests(app, monday), [])
})

test("the report carries the provider's own figures, in the project's language", async (t) => {
  const { app, admin, projectId, sync, sendAt } = await setup(t)
  await sync()
  const rule = await addRuleFor(app, admin)

  await sendDigest(app, rule, sendAt)
  const mongolian = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })

  // AllCall's approval figures, labelled by AllCall, under the core's own.
  assert.match(mongolian!.body, /Батлалт хүлээж буй ажил/)
  assert.match(mongolian!.body, /Хамгийн эртний батлалт хүлээж буй ажил/)

  await app.models.AlertDelivery.deleteMany({})
  await app.models.Project.updateOne({ _id: projectId }, { reportLanguage: 'en' })
  await sendDigest(app, rule, sendAt)
  const english = await app.models.AlertDelivery.findOne({ subject: /^digest:/ })

  assert.match(english!.body, /Work waiting for approval/)
  assert.match(english!.body, /Longest wait for approval/)
})

test('the report names the work finished, late and planned', async (t) => {
  const { app, admin, projectId, sync, addRule, sendAt } = await setup(t)
  await sync()
  const rule = await addRule()

  const { reporting, plan } = reportWeeks(sendAt, app.config.TIMEZONE, {})
  const day = (key: string) => new Date(`${key}T00:00:00Z`)
  const task = (fields: Record<string, unknown>) => app.models.Task.create({
    orgId: admin.organization._id,
    projectId,
    integrationId: admin.organization._id,
    source: { externalId: `named-${fields.title}`, externalKey: '0.1' },
    type: 'task',
    status: 'todo',
    isContainer: false,
    contentHash: 'h',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date(),
    ...fields
  })

  await task({ title: 'Closed in the week', status: 'done', completedAt: new Date(reporting.start.getTime() + 60_000) })
  await task({ title: 'Closed the week before', status: 'done', completedAt: new Date(reporting.start.getTime() - 60_000) })
  await task({ title: 'Long late', dueDate: day('2020-01-01'), progress: 40 })
  await task({ title: 'Sprint work', startDate: day(reporting.firstDay), dueDate: day(plan.firstDay) })

  await sendDigest(app, rule, sendAt)
  const { body, html } = (await app.models.AlertDelivery.findOne({ subject: /^digest:/ }))!

  assert.match(body, /- 0\.1 Closed in the week — \d\d\/\d\d/)
  assert.ok(!body.includes('Closed the week before'))
  assert.match(body, /- 0\.1 Long late — \d+ хоног/)
  assert.match(body, /- 0\.1 Sprint work — \d\d\/\d\d – \d\d\/\d\d/)
  // How late a task is, not how far along it claims to be.
  assert.ok(!/Long late.*40/.test(body))
  assert.match(html ?? '', /Long late/)
})

async function lateWorkWaiting (t: any) {
  const context = await setup(t)
  const { app, admin, projectId, sync, addRule, sendAt } = context
  await sync()
  const rule = await addRule()
  const integration = (await app.models.Integration.findOne({ projectId }))!

  const task = (title: string) => app.models.Task.create({
    orgId: admin.organization._id,
    projectId,
    integrationId: integration._id,
    source: { externalId: `noted-${title}`, externalKey: '0.2' },
    type: 'task',
    title,
    status: 'in_progress',
    isContainer: false,
    dueDate: new Date('2020-01-01T00:00:00Z'),
    contentHash: 'h',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })
  const [waiting] = await Promise.all([task('Waits on a reviewer'), task('Waits on nobody')])

  await allcall(app).Action.create({
    orgId: admin.organization._id,
    projectId,
    integrationId: integration._id,
    taskId: waiting._id,
    source: { externalId: 'noted-report', createdAt: new Date(sendAt.getTime() - 9.5 * 86_400_000) },
    type: 'progress_reported',
    reportedProgress: 100,
    reviewState: 'pending',
    attachments: [],
    contentHash: 'a',
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    lastChangedAt: new Date()
  })

  const send = async () => {
    await sendDigest(app, rule, sendAt)
    return (await app.models.AlertDelivery.findOne({ subject: /^digest:/ }))!
  }

  return { app, send }
}

test('late work waiting on approval says so, and for how long', async (t) => {
  const { send } = await lateWorkWaiting(t)
  const { body, html } = await send()

  assert.match(body, /Waits on a reviewer — \d+ хоног \(9 хоног Батлалт хүлээж байна\)/)
  assert.match(body, /Waits on nobody — \d+ хоног\n/)
  assert.match(html ?? '', /\(9 хоног Батлалт хүлээж байна\)/)
})

test('a provider that cannot say what is waiting does not take the report with it', async (t) => {
  const { app, send } = await lateWorkWaiting(t)
  const runtime = app.providers.allcall_pms
  const original = runtime.annotateTasks
  runtime.annotateTasks = async () => { throw new Error('unreachable') }
  t.after(() => { runtime.annotateTasks = original })

  const { body } = await send()

  assert.match(body, /Waits on a reviewer — \d+ хоног\n/)
  assert.ok(!body.includes('Батлалт хүлээж байна'))
})
