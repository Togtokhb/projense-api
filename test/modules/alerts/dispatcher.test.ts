import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { dispatch, retryFailedDeliveries } from '../../../src/modules/alerts/dispatcher.service'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelConfig, ChannelMessage } from '../../../src/modules/mail/types'
import { MAX_ATTEMPTS, retryDelayMs } from '../../../src/shared/retry'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.models.Project.create({
    orgId: admin.organization._id,
    name: '112 System'
  })

  const scope = { orgId: admin.organization._id, projectId: project._id }

  const addRule = (fields: Record<string, unknown> = {}) =>
    app.models.AlertRule.create({
      orgId: scope.orgId,
      trigger: 'health_changed',
      channel: 'log',
      recipients: { roles: ['admin'], userIds: [] },
      enabled: true,
      ...fields
    })

  const event = (fields: Record<string, unknown> = {}) => ({
    ...scope,
    trigger: 'health_changed' as const,
    language: 'mn' as const,
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    title: '112 System: health is now at risk',
    body: 'Approvals are waiting.',
    ...fields
  })

  return { app, admin, scope, project, addRule, event }
}

test('an event reaches the people a rule names', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await addRule()

  const result = await dispatch(app, event())

  assert.strictEqual(result.sent, 1)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.deepStrictEqual(delivery.recipients, [admin.user.email])
  assert.strictEqual(delivery.status, 'sent')
})

test('the same event is not sent twice on the same day', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()

  const first = await dispatch(app, event())
  const second = await dispatch(app, event())
  const third = await dispatch(app, event())

  assert.strictEqual(first.sent, 1)
  // A sync that runs every half hour must not produce a message every half
  // hour; this is the ordinary case, not an error.
  assert.strictEqual(second.duplicates, 1)
  assert.strictEqual(third.duplicates, 1)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 1)
})

test('a different state on the same day is a different message', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()

  await dispatch(app, event({ subject: 'health_changed:at_risk', status: 'at_risk' }))
  await dispatch(app, event({ subject: 'health_changed:critical', status: 'critical' }))

  // Getting worse is news even if something was already said this morning.
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 2)
})

test('the same event on the next day is sent again', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()

  await dispatch(app, event(), new Date('2026-09-01T06:00:00Z'))
  const next = await dispatch(app, event(), new Date('2026-09-02T06:00:00Z'))

  assert.strictEqual(next.sent, 1)
})

test('a rule only hears about the states it asked for', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule({ condition: { statuses: ['critical'] } })

  const ignored = await dispatch(app, event({ status: 'at_risk' }))
  assert.strictEqual(ignored.sent, 0)

  const wanted = await dispatch(app, event({
    status: 'critical',
    subject: 'health_changed:critical'
  }))
  assert.strictEqual(wanted.sent, 1)
})

test('a severity floor keeps small findings out of the report', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule({ trigger: 'insight_opened', condition: { minSeverity: 'medium' } })

  const quiet = await dispatch(app, event({
    trigger: 'insight_opened', subject: 'insight:a', severity: 'low'
  }))
  assert.strictEqual(quiet.sent, 0)

  const loud = await dispatch(app, event({
    trigger: 'insight_opened', subject: 'insight:b', severity: 'high'
  }))
  assert.strictEqual(loud.sent, 1)
})

test('a rule without a project speaks for every project', async (t) => {
  const { app, addRule, event, scope } = await setup(t)
  await addRule()

  const other = await app.models.Project.create({ orgId: scope.orgId, name: 'Second project' })
  const result = await dispatch(app, event({ projectId: other._id }))

  assert.strictEqual(result.sent, 1)
})

test('a rule bound to one project ignores the others', async (t) => {
  const { app, addRule, event, scope } = await setup(t)
  const other = await app.models.Project.create({ orgId: scope.orgId, name: 'Second project' })
  await addRule({ projectId: other._id })

  assert.strictEqual((await dispatch(app, event())).sent, 0)
  assert.strictEqual((await dispatch(app, event({ projectId: other._id }))).sent, 1)
})

test('two rules reaching the same person send it once', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await addRule()
  await addRule()

  const result = await dispatch(app, event())

  // Both rules are honoured — each gets its own record — but the person on
  // both of them is told once. Two rules is how a second audience is reached,
  // not how the first one is told twice.
  assert.strictEqual(result.sent, 1)
  assert.strictEqual(result.skipped, 1)

  const sent = await app.models.AlertDelivery.find({ status: 'sent' })
  const skipped = await app.models.AlertDelivery.find({ status: 'skipped' })

  assert.deepStrictEqual(sent[0].recipients, [admin.user.email])
  assert.deepStrictEqual(skipped[0].recipients, [])
  assert.match(skipped[0].warning!, /already had this from another rule/)
  assert.strictEqual(skipped[0].lastError, undefined)
})

test('a second rule still reaches the people the first one missed', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  const other = await signIn(app, { org: 'Alpha', role: 'manager', email: 'manager-alpha@example.com' })

  await addRule()
  await addRule({ recipients: { roles: ['admin', 'manager'], userIds: [] } })

  const result = await dispatch(app, event())

  assert.strictEqual(result.sent, 2)

  const rows = await app.models.AlertDelivery.find({ status: 'sent' }).sort({ createdAt: 1 })
  assert.deepStrictEqual(rows[0].recipients, [admin.user.email])
  // Only the one the first rule did not reach, and the record says why the
  // other is missing from it.
  assert.deepStrictEqual(rows[1].recipients, [other.user.email])
  assert.match(rows[1].warning!, /1 of its recipients already had this/)
})

test('a disabled account is not written to', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await addRule()
  await app.models.User.updateOne({ _id: admin.user._id }, { status: 'disabled' })

  const result = await dispatch(app, event())

  // Recorded rather than passed over: a rule that reaches nobody looks like a
  // working rule from the outside.
  assert.strictEqual(result.skipped, 1)
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'skipped')
  // A warning, not an error: nothing broke, there was simply nobody left.
  assert.match(delivery.warning!, /No active recipients/)
  assert.strictEqual(delivery.lastError, undefined)
})

test('a rule cannot reach a person in another organization', async (t) => {
  const { app, addRule, event } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })
  await addRule({ recipients: { roles: ['admin'], userIds: [outsider.user._id] } })

  await dispatch(app, event())

  const [delivery] = await app.models.AlertDelivery.find({})
  // Recipients are resolved inside the organization, so naming somebody else's
  // user id reaches nobody.
  assert.ok(!delivery.recipients.includes(outsider.user.email))
})

test('a disabled rule sends nothing', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule({ enabled: false })

  assert.strictEqual((await dispatch(app, event())).sent, 0)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 0)
})

test('an event nobody asked about is not recorded', async (t) => {
  const { app, event } = await setup(t)

  const result = await dispatch(app, event())

  assert.deepStrictEqual(result, { sent: 0, skipped: 0, duplicates: 0, failed: 0 })
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 0)
})

test('another organization does not receive the event', async (t) => {
  const { app, event } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  await app.models.AlertRule.create({
    orgId: outsider.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: ['admin'], userIds: [] },
    enabled: true
  })

  const result = await dispatch(app, event())

  assert.strictEqual(result.sent, 0)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 0)
})

test('a project of another organization is refused when a rule is created', async (t) => {
  const { app, admin } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })
  const foreign = await app.models.Project.create({
    orgId: outsider.organization._id,
    name: 'Beta project'
  })

  const res = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: foreign._id.toHexString(),
      trigger: 'health_changed',
      recipients: { roles: ['admin'] }
    }
  })

  assert.strictEqual(res.statusCode, 400)
})

test('a rule that names nobody is refused', async (t) => {
  const { app, admin } = await setup(t)

  const res = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: { trigger: 'health_changed', recipients: {} }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /at least one role, user or recipient/)
})

test('an address named in a rule is dropped, not honoured', async (t) => {
  const { app, admin } = await setup(t)

  const res = await app.inject({
    url: '/api/alerts/rules',
    method: 'POST',
    headers: admin.headers,
    payload: {
      trigger: 'health_changed',
      // There is no field for this. An address would carry an organization's
      // project data to anyone, so the schema has nowhere to put it and the
      // value never reaches the service.
      recipients: { roles: ['admin'], emails: ['someone@example.com'] }
    }
  })

  assert.strictEqual(res.statusCode, 201)

  const stored = await app.models.AlertRule.findOne({})
  assert.ok(!('emails' in (stored!.recipients as object)))
  assert.deepStrictEqual(stored!.recipients.roles, ['admin'])
})

test('the rule list shows how many people it currently reaches', async (t) => {
  const { app, admin, addRule } = await setup(t)
  await addRule({ recipients: { roles: ['manager'], userIds: [] } })

  const res = await app.inject({ url: '/api/alerts/rules', headers: admin.headers })
  const [rule] = JSON.parse(res.payload).items

  // Nobody holds that role yet, and a rule reaching nobody is invisible until
  // a report fails to arrive.
  assert.strictEqual(rule.recipientCount, 0)

  await signIn(app, { org: 'Alpha', role: 'manager' })
  const after = await app.inject({ url: '/api/alerts/rules', headers: admin.headers })
  assert.strictEqual(JSON.parse(after.payload).items[0].recipientCount, 1)
})

test('somebody chosen by role and by name is written to once', async (t) => {
  const { app, admin, addRule, event } = await setup(t)

  // The same person twice over: they hold the role the rule names, and they
  // are named individually as well. A screen that offers both makes this the
  // ordinary case, not a mistake to be guarded against.
  await addRule({ recipients: { roles: ['admin'], userIds: [admin.user._id] } })

  const result = await dispatch(app, event())

  assert.strictEqual(result.sent, 1)
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.deepStrictEqual(delivery.recipients, [admin.user.email])
})

test('naming somebody who cannot sign in does not reach them', async (t) => {
  const { app, admin, addRule, event } = await setup(t)

  const invited = await app.models.User.create({
    orgId: admin.organization._id,
    email: 'shine@alpha.mn',
    name: 'Шинэ хүн',
    role: 'admin',
    status: 'invited'
  })

  await addRule({ recipients: { roles: [], userIds: [invited._id] } })

  const result = await dispatch(app, event())

  // Naming a person does not override the state of their account: an address
  // that has never been answered is not somewhere to start sending.
  assert.strictEqual(result.sent, 0)
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'skipped')
  assert.ok(!delivery.recipients.includes('shine@alpha.mn'))
})

test('a delivery says which project and which rule it came from', async (t) => {
  const { app, admin, scope, addRule, event } = await setup(t)
  const rule = await addRule()
  await dispatch(app, event())

  const res = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  const [delivery] = JSON.parse(res.payload).items

  // Without these the log can only be read whole, and "did this project's
  // report go out" has to be answered by eye.
  assert.strictEqual(delivery.projectId, scope.projectId.toHexString())
  assert.strictEqual(delivery.ruleId, rule._id.toHexString())
})

test('the log can be narrowed to one project', async (t) => {
  const { app, admin, scope, addRule, event } = await setup(t)
  await addRule()

  const other = await app.models.Project.create({ orgId: scope.orgId, name: 'Өөр төсөл' })
  await dispatch(app, event())
  await dispatch(app, event({ projectId: other._id, subject: 'health_changed:critical' }))

  const all = await app.inject({ url: '/api/alerts/deliveries', headers: admin.headers })
  assert.strictEqual(JSON.parse(all.payload).total, 2)

  const mine = await app.inject({
    url: `/api/alerts/deliveries?projectId=${scope.projectId.toHexString()}`,
    headers: admin.headers
  })
  const body = JSON.parse(mine.payload)
  assert.strictEqual(body.total, 1)
  assert.strictEqual(body.items[0].projectId, scope.projectId.toHexString())
})

test('the total counts everything the filter matches, not the page', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await addRule()

  for (let n = 0; n < 5; n++) {
    await dispatch(app, event({ subject: `health_changed:${n}` }))
  }

  const res = await app.inject({ url: '/api/alerts/deliveries?limit=2', headers: admin.headers })
  const body = JSON.parse(res.payload)

  // A page of two out of five. Reporting two would tell a reader there is
  // nothing more to look at.
  assert.strictEqual(body.items.length, 2)
  assert.strictEqual(body.total, 5)
  assert.strictEqual(body.limit, 2)

  const next = await app.inject({
    url: '/api/alerts/deliveries?limit=2&offset=4', headers: admin.headers
  })
  assert.strictEqual(JSON.parse(next.payload).items.length, 1)
})

test('an id that could not name anything is refused, not silently ignored', async (t) => {
  const { app, admin } = await setup(t)

  const res = await app.inject({
    url: '/api/alerts/deliveries?projectId=not-an-id', headers: admin.headers
  })

  // An empty list would make a typo look like a project nobody has written to.
  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /projectId/)
})

/** Makes the next sends fail, the way a mail service having a bad minute does. */
function breakSending (t: any, failures: number) {
  const original = CHANNELS.log.send
  let left = failures
  const attempts: number[] = []

  CHANNELS.log.send = async (message: ChannelMessage, config: ChannelConfig) => {
    attempts.push(1)
    if (left-- > 0) throw new Error('the mail service said no')
    return original(message, config)
  }
  t.after(() => { CHANNELS.log.send = original })

  return { count: () => attempts.length }
}

test('a message that could not be sent is kept for another attempt', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()
  breakSending(t, 1)

  const result = await dispatch(app, event())

  assert.strictEqual(result.failed, 1)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'failed')
  assert.strictEqual(delivery.attempts, 1)
  // Without this nothing would ever pick it up: the row exists, so the guard
  // that stops a report repeating also stopped it from being sent at all.
  assert.ok(delivery.nextAttemptAt, 'expected a time to try again')
})

test('nothing is tried again before it is due', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()
  const sending = breakSending(t, 1)

  const at = new Date()
  await dispatch(app, event(), at)
  const before = sending.count()

  const outcome = await retryFailedDeliveries(app, at)

  assert.deepStrictEqual(outcome, { sent: 0, failed: 0, abandoned: 0 })
  assert.strictEqual(sending.count(), before, 'nothing should have been sent')
})

test('what failed is sent again from the record, not built again', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()
  breakSending(t, 1)

  const at = new Date()
  await dispatch(app, event({ html: '<p>the rich one</p>' }), at)

  const later = new Date(at.getTime() + retryDelayMs(1)! + 1000)
  const outcome = await retryFailedDeliveries(app, later)

  assert.deepStrictEqual(outcome, { sent: 1, failed: 0, abandoned: 0 })

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'sent')
  assert.ok(delivery.sentAt)
  assert.strictEqual(delivery.nextAttemptAt, undefined)
  // The message was read back off the row: nothing was measured again and no
  // model was asked again.
  assert.strictEqual(delivery.html, '<p>the rich one</p>')
})

test('one message is claimed by one attempt, however many are running', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()
  breakSending(t, 1)

  const at = new Date()
  await dispatch(app, event(), at)
  const later = new Date(at.getTime() + retryDelayMs(1)! + 1000)

  // What two instances ticking at the same moment would do. The second finds
  // nothing because the first has already taken it.
  const [first, second] = await Promise.all([
    retryFailedDeliveries(app, later),
    retryFailedDeliveries(app, later)
  ])

  assert.strictEqual(first.sent + second.sent, 1)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments({ status: 'sent' }), 1)
})

test('trying for ever is not trying: a message is given up on', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()
  breakSending(t, 99)

  let at = new Date()
  await dispatch(app, event(), at)

  for (let attempt = 1; attempt < MAX_ATTEMPTS + 2; attempt++) {
    at = new Date(at.getTime() + 3 * 60 * 60 * 1000)
    await retryFailedDeliveries(app, at)
  }

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'failed')
  assert.strictEqual(delivery.attempts, MAX_ATTEMPTS)
  // Nothing will pick it up again. The row says what happened and why.
  assert.strictEqual(delivery.nextAttemptAt, undefined)
  assert.match(delivery.lastError!, /the mail service said no/)
})

test('a message whose rule is gone is not sent again', async (t) => {
  const { app, addRule, event } = await setup(t)
  const rule = await addRule()
  breakSending(t, 1)

  const at = new Date()
  await dispatch(app, event(), at)
  await app.models.AlertRule.deleteOne({ _id: rule._id })

  const later = new Date(at.getTime() + retryDelayMs(1)! + 1000)
  const outcome = await retryFailedDeliveries(app, later)

  assert.deepStrictEqual(outcome, { sent: 0, failed: 0, abandoned: 1 })

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.lastError, 'Rule is gone')
  assert.strictEqual(delivery.nextAttemptAt, undefined)
})

test('a message nobody was there to receive is not tried again', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()

  // Skipped, not failed: there was nobody to tell, which a later attempt will
  // not change on its own.
  await app.models.User.updateMany({}, { status: 'disabled' })
  const result = await dispatch(app, event())

  assert.strictEqual(result.skipped, 1)

  const outcome = await retryFailedDeliveries(app, new Date(Date.now() + 86_400_000))
  assert.deepStrictEqual(outcome, { sent: 0, failed: 0, abandoned: 0 })
})

/** A row left claimed by an instance that stopped before it finished. */
async function stuck (app: any, rule: any, scope: any, attempts: number, claimedAt: Date) {
  return app.models.AlertDelivery.create({
    ...scope,
    ruleId: rule._id,
    subject: 'health_changed:at_risk',
    periodKey: '2026-10-23',
    channel: 'log',
    recipients: ['admin-alpha@example.com'],
    title: '112 System',
    body: 'Approvals are waiting.',
    language: 'mn',
    status: 'sending',
    attempts,
    nextAttemptAt: claimedAt
  })
}

test('an attempt that never finished is taken back', async (t) => {
  const { app, addRule, scope } = await setup(t)
  const rule = await addRule()

  const at = new Date()
  await stuck(app, rule, scope, 1, new Date(at.getTime() - 60_000))

  // Nothing releases a claim when the process holding it stops. Without this
  // the one message nobody received is the one nobody can send again.
  const outcome = await retryFailedDeliveries(app, at)

  assert.strictEqual(outcome.sent, 1)
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'sent')
})

test('a stuck attempt that has used its tries is left where it is', async (t) => {
  const { app, addRule, scope } = await setup(t)
  const rule = await addRule()

  const at = new Date()
  await stuck(app, rule, scope, MAX_ATTEMPTS, new Date(at.getTime() - 60_000))

  const outcome = await retryFailedDeliveries(app, at)

  // Taking a claim back is for an attempt that was interrupted, not a way
  // around the limit on how many are made.
  assert.deepStrictEqual(outcome, { sent: 0, failed: 0, abandoned: 0 })
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'sending')
  assert.strictEqual(delivery.attempts, MAX_ATTEMPTS)
})
