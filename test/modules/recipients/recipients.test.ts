import { test } from 'node:test'
import * as assert from 'node:assert'
import { unsubscribeLink } from '../../../src/modules/mail/templates/subscription'
import { build, resetDatabase, signIn } from '../../helper'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelMessage } from '../../../src/modules/mail/types'
import { dispatch } from '../../../src/modules/alerts/dispatcher.service'

/**
 * Every message the log channel was handed during one test.
 *
 * The channel is the last thing before the outside world, so watching it is
 * what proves who actually received something — a delivery record only says who
 * was meant to.
 */
function capture (t: any): ChannelMessage[] {
  const sent: ChannelMessage[] = []
  const original = CHANNELS.log.send

  CHANNELS.log.send = async (message) => { sent.push(message) }
  t.after(() => { CHANNELS.log.send = original })

  return sent
}

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  const project = await app.models.Project.create({
    orgId: manager.organization._id,
    name: '112 System'
  })

  return { app, manager, project }
}

test('an added address is not written to until it confirms', async (t) => {
  const { app, manager } = await setup(t)
  const sent = capture(t)

  const response = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', title: 'CEO' }
  })

  assert.strictEqual(response.statusCode, 201)
  assert.strictEqual(response.json().status, 'pending')
  // The confirmation itself is the one message an unconfirmed address gets.
  assert.strictEqual(sent.length, 1)
  assert.match(sent[0].text, /\/verify-email\//)

  const rule = await app.models.AlertRule.create({
    orgId: manager.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: [], userIds: [], recipientIds: [response.json().id] },
    enabled: true
  })

  const result = await dispatch(app, {
    orgId: manager.organization._id,
    projectId: (await app.models.Project.findOne({}))!._id,
    trigger: 'health_changed',
    language: 'mn',
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    title: '112 System',
    body: 'Approvals are waiting.'
  })

  // The person who typed the address is not the person who reads it. Until the
  // address itself answers, a mistyped letter must stay harmless.
  assert.strictEqual(result.sent, 0)
  assert.strictEqual(result.skipped, 1)
  assert.strictEqual(sent.length, 1)
  assert.ok(rule)
})

test('the token in the link confirms the address, and works once', async (t) => {
  const { app, manager } = await setup(t)
  capture(t)

  const created = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn' }
  })

  const stored = await app.models.Recipient
    .findById(created.json().id)
    .select('+verificationToken')
  const token = stored!.verificationToken!

  const first = await app.inject({ method: 'GET', url: `/api/recipients/verify/${token}` })
  assert.strictEqual(first.statusCode, 200)

  const after = await app.models.Recipient.findById(created.json().id)
  assert.strictEqual(after!.status, 'verified')

  // A link that keeps working is a link that can be replayed.
  const second = await app.inject({ method: 'GET', url: `/api/recipients/verify/${token}` })
  assert.strictEqual(second.statusCode, 404)
})

test('a confirmed address receives the report with its own way out', async (t) => {
  const { app, manager, project } = await setup(t)
  const sent = capture(t)

  const recipient = await app.models.Recipient.create({
    orgId: manager.organization._id,
    name: 'B. Ganbold',
    email: 'ceo@mobicom.mn',
    status: 'verified',
    verifiedAt: new Date(),
    unsubscribeToken: 'unsubscribe-token-for-the-chief-executive',
    addedBy: manager.user._id
  })

  await app.models.AlertRule.create({
    orgId: manager.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: ['manager'], userIds: [], recipientIds: [recipient._id] },
    enabled: true
  })

  const result = await dispatch(app, {
    orgId: manager.organization._id,
    projectId: project._id,
    trigger: 'health_changed',
    language: 'mn',
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    title: '112 System',
    body: 'Approvals are waiting.'
  })

  assert.strictEqual(result.sent, 1)

  // Two sends, not one: the way out at the bottom has to belong to the person
  // reading it, or one reader could remove another.
  assert.strictEqual(sent.length, 2)

  const toManager = sent.find((message) => message.to.includes(manager.user.email))!
  const toChief = sent.find((message) => message.to.includes('ceo@mobicom.mn'))!

  assert.doesNotMatch(toManager.text, /unsubscribe/)
  assert.match(toChief.text, /unsubscribe\/unsubscribe-token-for-the-chief-executive/)
})

test("the way out is written in the message's own language", async (t) => {
  const { app, manager, project } = await setup(t)
  const sent = capture(t)

  const recipient = await app.models.Recipient.create({
    orgId: manager.organization._id,
    name: 'B. Ganbold',
    email: 'ceo@mobicom.mn',
    status: 'verified',
    verifiedAt: new Date(),
    unsubscribeToken: 'a-way-out',
    addedBy: manager.user._id
  })

  await app.models.AlertRule.create({
    orgId: manager.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: [], userIds: [], recipientIds: [recipient._id] },
    enabled: true
  })

  const send = (language: 'mn' | 'en') => dispatch(app, {
    orgId: manager.organization._id,
    projectId: project._id,
    trigger: 'health_changed',
    language,
    subject: `health_changed:${language}`,
    status: 'at_risk',
    title: '112 System',
    body: 'Approvals are waiting.'
  })

  await send('mn')
  await send('en')

  const [mongolian, english] = sent.filter((message) => message.to.includes('ceo@mobicom.mn'))

  // Compared against the template rather than against a sentence written out
  // here: the wording belongs to the template, and a copy of it would drift.
  const footer = (language: 'mn' | 'en') =>
    unsubscribeLink(language, app.config.APP_URL, 'a-way-out').text

  assert.ok(mongolian.text.endsWith(footer('mn')), 'expected the Mongolian way out')
  assert.ok(english.text.endsWith(footer('en')), 'expected the English way out')
  assert.notStrictEqual(footer('mn'), footer('en'))
})

test('the link at the bottom stops the reports', async (t) => {
  const { app, manager, project } = await setup(t)
  const sent = capture(t)

  const recipient = await app.models.Recipient.create({
    orgId: manager.organization._id,
    name: 'B. Ganbold',
    email: 'ceo@mobicom.mn',
    status: 'verified',
    verifiedAt: new Date(),
    unsubscribeToken: 'unsubscribe-token-for-the-chief-executive',
    addedBy: manager.user._id
  })

  await app.models.AlertRule.create({
    orgId: manager.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: [], userIds: [], recipientIds: [recipient._id] },
    enabled: true
  })

  const response = await app.inject({
    method: 'GET',
    url: '/api/recipients/unsubscribe/unsubscribe-token-for-the-chief-executive'
  })
  assert.strictEqual(response.statusCode, 200)

  const result = await dispatch(app, {
    orgId: manager.organization._id,
    projectId: project._id,
    trigger: 'health_changed',
    language: 'mn',
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    title: '112 System',
    body: 'Approvals are waiting.'
  })

  // Leaving has to be the end of it, not a pause until the next rule change.
  assert.strictEqual(result.sent, 0)
  assert.strictEqual(sent.length, 0)
})

test('one organization cannot reach another organization\'s list', async (t) => {
  const { app, manager } = await setup(t)
  capture(t)

  const other = await signIn(app, { org: 'Beta', role: 'manager', email: 'beta@example.com' })

  const created = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn' }
  })

  const seen = await app.inject({
    method: 'GET',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${other.token}` }
  })
  assert.strictEqual(seen.json().total, 0)

  const named = await app.inject({
    method: 'POST',
    url: '/api/alerts/rules',
    headers: { authorization: `Bearer ${other.token}` },
    payload: {
      trigger: 'health_changed',
      channel: 'log',
      recipients: { recipientIds: [created.json().id] }
    }
  })

  // Not forbidden but unknown: the answer must not confirm that the id exists.
  assert.strictEqual(named.statusCode, 400)
})

test('the same address cannot be added twice', async (t) => {
  const { app, manager } = await setup(t)
  capture(t)

  const payload = { name: 'B. Ganbold', email: 'ceo@mobicom.mn' }
  const headers = { authorization: `Bearer ${manager.token}` }

  await app.inject({ method: 'POST', url: '/api/recipients', headers, payload })
  const again = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers,
    payload: { ...payload, email: 'CEO@mobicom.mn' }
  })

  // Case is not identity: one address, one row, one confirmation.
  assert.strictEqual(again.statusCode, 409)
})

test('a viewer may look at the list but not add to it', async (t) => {
  const { app } = await setup(t)
  capture(t)

  const viewer = await signIn(app, { org: 'Gamma', role: 'viewer', email: 'viewer@example.com' })
  const headers = { authorization: `Bearer ${viewer.token}` }

  assert.strictEqual((await app.inject({ method: 'GET', url: '/api/recipients', headers })).statusCode, 200)

  const added = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers,
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn' }
  })
  assert.strictEqual(added.statusCode, 403)
})

test('removing an address also removes it from the rules that named it', async (t) => {
  const { app, manager } = await setup(t)
  capture(t)

  const created = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn' }
  })

  const rule = await app.models.AlertRule.create({
    orgId: manager.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: [], userIds: [], recipientIds: [created.json().id] },
    enabled: true
  })

  await app.inject({
    method: 'DELETE',
    url: `/api/recipients/${created.json().id}`,
    headers: { authorization: `Bearer ${manager.token}` }
  })

  // An id left behind resolves to nobody, which reads as a working rule.
  const after = await app.models.AlertRule.findById(rule._id)
  assert.deepStrictEqual(after!.recipients.recipientIds, [])
})

test('the address list is paged and counts what it does not show', async (t) => {
  const { app, manager } = await setup(t)

  for (let n = 0; n < 4; n++) {
    await app.models.Recipient.create({
      orgId: manager.organization._id,
      name: `Хүлээн авагч ${n}`,
      email: `hun${n}@mobicom.mn`,
      status: 'verified',
      unsubscribeToken: `token-${n}`,
      addedBy: manager.user._id
    })
  }

  const res = await app.inject({
    url: '/api/recipients?limit=3',
    headers: { authorization: `Bearer ${manager.token}` }
  })
  const body = JSON.parse(res.payload)

  assert.strictEqual(body.items.length, 3)
  assert.strictEqual(body.total, 4)
  assert.strictEqual(body.limit, 3)

  const rest = await app.inject({
    url: '/api/recipients?limit=3&offset=3',
    headers: { authorization: `Bearer ${manager.token}` }
  })
  assert.strictEqual(JSON.parse(rest.payload).items.length, 1)
})
