import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { audienceLanguages, dispatch, retryFailedDeliveries } from '../../../src/modules/alerts/dispatcher.service'
import { unsubscribeLink } from '../../../src/modules/mail/templates/subscription'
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

  const event = ({ html, ...fields }: Record<string, unknown> = {}) => ({
    ...scope,
    trigger: 'health_changed' as const,
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    messages: {
      mn: {
        title: '112 System: health is now at risk',
        body: 'Approvals are waiting.',
        ...(html ? { html: html as string } : {})
      }
    },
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
  assert.strictEqual(delivery.messages?.mn?.html, '<p>the rich one</p>')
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

/**
 * What the channel was handed, after any failures asked for. One helper rather
 * than two wrapped around each other, so the channel is put back exactly once.
 */
function watchSending (t: any, failures = 0) {
  const original = CHANNELS.log.send
  const sent: ChannelMessage[] = []
  let left = failures

  CHANNELS.log.send = async (message: ChannelMessage) => {
    if (left-- > 0) throw new Error('the mail service said no')
    sent.push(message)
  }
  t.after(() => { CHANNELS.log.send = original })

  return sent
}

const BOTH = {
  mn: { title: 'Монгол гарчиг', body: 'Монгол бие.', html: '<p>Монгол</p>' },
  en: { title: 'English title', body: 'English body.', html: '<p>English</p>' }
}

/**
 * An organization reading in two languages: the administrator who set it up
 * (Mongolian, nobody having said otherwise), a colleague who reads English,
 * and an English-reading address without an account.
 */
async function mixedAudience (app: any, admin: any, addRule: any) {
  const colleague = await app.models.User.create({
    orgId: admin.organization._id,
    email: 'english-admin@alpha.mn',
    name: 'English admin',
    role: 'admin',
    language: 'en'
  })

  const recipient = await app.models.Recipient.create({
    orgId: admin.organization._id,
    name: 'J. Smith',
    email: 'smith@partner.com',
    language: 'en',
    status: 'verified',
    verifiedAt: new Date(),
    unsubscribeToken: 'english-way-out-long-enough-to-pass',
    addedBy: admin.user._id
  })

  const rule = await addRule({ recipients: { roles: ['admin'], userIds: [], recipientIds: [recipient._id] } })

  return { colleague, recipient, rule }
}

test('each reader is sent their own language: one send per language, one per address', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await mixedAudience(app, admin, addRule)
  const sent = watchSending(t)

  const result = await dispatch(app, event({ messages: BOTH }))

  assert.strictEqual(result.sent, 1)
  assert.strictEqual(sent.length, 3)

  const toMongolian = sent.find((message) => message.to.includes(admin.user.email))!
  const toEnglish = sent.find((message) => message.to.includes('english-admin@alpha.mn'))!
  const toAddress = sent.find((message) => message.to.includes('smith@partner.com'))!

  // People with accounts share a send with those who read what they read, and
  // nobody else.
  assert.deepStrictEqual(toMongolian.to, [admin.user.email])
  assert.deepStrictEqual(toEnglish.to, ['english-admin@alpha.mn'])
  assert.strictEqual(toMongolian.subject, 'Монгол гарчиг')
  assert.strictEqual(toMongolian.text, 'Монгол бие.')
  assert.strictEqual(toEnglish.subject, 'English title')
  assert.strictEqual(toEnglish.text, 'English body.')

  const footer = unsubscribeLink('en', app.config.APP_URL, 'english-way-out-long-enough-to-pass')
  assert.strictEqual(toAddress.subject, 'English title')
  assert.strictEqual(toAddress.text, 'English body.' + footer.text)
  assert.strictEqual(toAddress.html, '<p>English</p>' + footer.html)

  // The record keeps every language it was sent in, and lists by the default's title.
  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.title, 'Монгол гарчиг')
  assert.strictEqual(delivery.messages!.mn!.body, 'Монгол бие.')
  assert.strictEqual(delivery.messages!.en!.body, 'English body.')
  assert.deepStrictEqual([...delivery.recipients].sort(), [admin.user.email, 'english-admin@alpha.mn', 'smith@partner.com'].sort())
})

test('a reader whose language was not written gets the default, but leaves in their own', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await mixedAudience(app, admin, addRule)
  const sent = watchSending(t)

  const result = await dispatch(app, event({ messages: { mn: BOTH.mn } }))

  assert.strictEqual(result.sent, 1)

  const toEnglish = sent.find((message) => message.to.includes('english-admin@alpha.mn'))!
  const toAddress = sent.find((message) => message.to.includes('smith@partner.com'))!

  // Somebody who changed language between the writing and the sending still
  // gets the message rather than nothing.
  assert.strictEqual(toEnglish.text, 'Монгол бие.')
  // Both account holders share the one send there is a language for.
  assert.deepStrictEqual([...toEnglish.to].sort(), [admin.user.email, 'english-admin@alpha.mn'].sort())

  // And whatever else they cannot read, they can read how to leave.
  const footer = unsubscribeLink('en', app.config.APP_URL, 'english-way-out-long-enough-to-pass')
  assert.strictEqual(toAddress.text, 'Монгол бие.' + footer.text)
})

test('without the default either, a reader gets the language there is', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await addRule()
  const sent = watchSending(t)

  const result = await dispatch(app, event({ messages: { en: BOTH.en } }))

  assert.strictEqual(result.sent, 1)
  assert.deepStrictEqual(sent[0].to, [admin.user.email])
  assert.strictEqual(sent[0].text, 'English body.')

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.title, 'English title')
})

test('an event with no message in any language is refused', async (t) => {
  const { app, addRule, event } = await setup(t)
  await addRule()

  await assert.rejects(() => dispatch(app, event({ messages: {} })), /at least one language/)
  assert.strictEqual(await app.models.AlertDelivery.countDocuments(), 0)
})

test('a second attempt sends each reader their own language again', async (t) => {
  const { app, admin, addRule, event } = await setup(t)
  await mixedAudience(app, admin, addRule)
  const sent = watchSending(t, 1)

  const at = new Date()
  const first = await dispatch(app, event({ messages: BOTH }), at)
  assert.strictEqual(first.failed, 1)

  const later = new Date(at.getTime() + retryDelayMs(1)! + 1000)
  const outcome = await retryFailedDeliveries(app, later)
  assert.deepStrictEqual(outcome, { sent: 1, failed: 0, abandoned: 0 })

  const toMongolian = sent.find((message) => message.to.includes(admin.user.email))!
  const toEnglish = sent.find((message) => message.to.includes('english-admin@alpha.mn'))!
  const toAddress = sent.find((message) => message.to.includes('smith@partner.com'))!

  assert.strictEqual(toMongolian.text, 'Монгол бие.')
  assert.strictEqual(toMongolian.html, '<p>Монгол</p>')
  assert.strictEqual(toEnglish.text, 'English body.')
  const footer = unsubscribeLink('en', app.config.APP_URL, 'english-way-out-long-enough-to-pass')
  assert.strictEqual(toAddress.text, 'English body.' + footer.text)
  assert.strictEqual(toAddress.html, '<p>English</p>' + footer.html)
})

/** A failed row as it was written before messages were kept per language. */
async function legacyRow (app: any, rule: any, scope: any, fields: Record<string, unknown>) {
  return app.models.AlertDelivery.collection.insertOne({
    ...scope,
    ruleId: rule._id,
    subject: 'health_changed:at_risk',
    periodKey: '2026-10-23',
    channel: 'log',
    recipients: [],
    title: 'Legacy title',
    status: 'failed',
    attempts: 1,
    nextAttemptAt: new Date(Date.now() - 60_000),
    createdAt: new Date(),
    updatedAt: new Date(),
    ...fields
  })
}

test('a row failed before the change is sent again in the language it was written in', async (t) => {
  const { app, admin, scope, addRule } = await setup(t)
  const { rule } = await mixedAudience(app, admin, addRule)
  const sent = watchSending(t)

  await legacyRow(app, rule, scope, { body: 'Legacy body.', html: '<p>Legacy</p>', language: 'en' })

  const outcome = await retryFailedDeliveries(app, new Date())
  assert.deepStrictEqual(outcome, { sent: 1, failed: 0, abandoned: 0 })

  // One language for everybody, which is all the row holds.
  const toMongolian = sent.find((message) => message.to.includes(admin.user.email))!
  assert.strictEqual(toMongolian.subject, 'Legacy title')
  assert.strictEqual(toMongolian.text, 'Legacy body.')
  assert.strictEqual(toMongolian.html, '<p>Legacy</p>')

  const toAddress = sent.find((message) => message.to.includes('smith@partner.com'))!
  const footer = unsubscribeLink('en', app.config.APP_URL, 'english-way-out-long-enough-to-pass')
  assert.strictEqual(toAddress.text, 'Legacy body.' + footer.text)
})

test('a row failed before the change with no language reads as the default', async (t) => {
  const { app, admin, scope, addRule } = await setup(t)
  await addRule({ recipients: { roles: ['admin'], userIds: [] } })
  const rule = await app.models.AlertRule.findOne({})
  const sent = watchSending(t)

  await legacyRow(app, rule, scope, { body: 'Legacy body.' })

  const outcome = await retryFailedDeliveries(app, new Date())
  assert.deepStrictEqual(outcome, { sent: 1, failed: 0, abandoned: 0 })
  assert.deepStrictEqual(sent[0].to, [admin.user.email])
  assert.strictEqual(sent[0].text, 'Legacy body.')
})

test('a row that holds no message at all is given up on, not sent empty', async (t) => {
  const { app, scope, addRule } = await setup(t)
  const rule = await addRule()
  const sent = watchSending(t)

  await legacyRow(app, rule, scope, {})

  const outcome = await retryFailedDeliveries(app, new Date())

  assert.deepStrictEqual(outcome, { sent: 0, failed: 0, abandoned: 1 })
  assert.strictEqual(sent.length, 0)

  const [delivery] = await app.models.AlertDelivery.find({})
  assert.strictEqual(delivery.status, 'failed')
  assert.strictEqual(delivery.lastError, 'The message was not kept')
  assert.strictEqual(delivery.nextAttemptAt, undefined)
})

test('the languages an event needs are those of the people it would reach', async (t) => {
  const { app, admin, scope, addRule } = await setup(t)
  const query = { ...scope, trigger: 'health_changed' as const, status: 'at_risk' }

  // Nobody asked: nothing to write.
  assert.deepStrictEqual([...await audienceLanguages(app, query)], [])

  const disabled = await app.models.User.create({
    orgId: admin.organization._id,
    email: 'closed@alpha.mn',
    name: 'Closed account',
    role: 'admin',
    status: 'disabled',
    language: 'en'
  })

  const address = (email: string, status: string) => app.models.Recipient.create({
    orgId: admin.organization._id,
    name: 'Somebody',
    email,
    language: 'en',
    status,
    unsubscribeToken: `${status}-way-out-long-enough-to-pass`,
    addedBy: admin.user._id
  })
  const pending = await address('pending@partner.com', 'pending')
  const left = await address('left@partner.com', 'unsubscribed')

  const rule = await addRule({
    recipients: { roles: ['admin'], userIds: [disabled._id], recipientIds: [pending._id, left._id] }
  })

  // A closed account, an address that never confirmed and one that left are
  // nobody to write for.
  assert.deepStrictEqual([...await audienceLanguages(app, query)], ['mn'])

  const confirmed = await address('smith@partner.com', 'verified')
  await app.models.AlertRule.updateOne(
    { _id: rule._id },
    { $push: { 'recipients.recipientIds': confirmed._id } }
  )
  assert.deepStrictEqual([...await audienceLanguages(app, query)].sort(), ['en', 'mn'])

  // A rule that would not hear about this event does not add its readers.
  const english = await app.models.User.create({
    orgId: admin.organization._id,
    email: 'english-manager@alpha.mn',
    name: 'English manager',
    role: 'manager',
    language: 'en'
  })
  await app.models.AlertRule.deleteOne({ _id: rule._id })
  await addRule({ recipients: { roles: [], userIds: [english._id] }, condition: { statuses: ['critical'] } })
  await addRule({ recipients: { roles: [], userIds: [english._id] }, enabled: false })
  await addRule({ recipients: { roles: [], userIds: [english._id] }, trigger: 'integration_failed' })

  assert.deepStrictEqual([...await audienceLanguages(app, query)], [])
  assert.deepStrictEqual([...await audienceLanguages(app, { ...query, status: 'critical' })], ['en'])

  // Nor does another organization's rule, or one bound to another project.
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })
  await app.models.User.updateOne({ _id: outsider.user._id }, { language: 'mn' })
  await app.models.AlertRule.create({
    orgId: outsider.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: ['admin'], userIds: [] },
    enabled: true
  })
  const other = await app.models.Project.create({ orgId: scope.orgId, name: 'Other project' })
  await addRule({ projectId: other._id })

  assert.deepStrictEqual([...await audienceLanguages(app, query)], [])
})
