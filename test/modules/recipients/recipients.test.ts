import { test } from 'node:test'
import * as assert from 'node:assert'
import { unsubscribeLink, verificationSubject, verificationText } from '../../../src/modules/mail/templates/subscription'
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
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', title: 'CEO', language: 'mn' }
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
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    messages: { mn: { title: '112 System', body: 'Approvals are waiting.' } }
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
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', language: 'mn' }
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
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    messages: { mn: { title: '112 System', body: 'Approvals are waiting.' } }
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

test("the way out is written in the reader's own language", async (t) => {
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

  const send = async (language: 'mn' | 'en') => {
    await app.models.Recipient.updateOne({ _id: recipient._id }, { language })
    await dispatch(app, {
      orgId: manager.organization._id,
      projectId: project._id,
      trigger: 'health_changed',
      subject: `health_changed:${language}`,
      status: 'at_risk',
      messages: {
        mn: { title: '112 System', body: 'Approvals are waiting.' },
        en: { title: '112 System', body: 'Approvals are waiting.' }
      }
    })
  }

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
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    messages: { mn: { title: '112 System', body: 'Approvals are waiting.' } }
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
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', language: 'mn' }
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

  const payload = { name: 'B. Ganbold', email: 'ceo@mobicom.mn', language: 'mn' }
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
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', language: 'mn' }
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
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', language: 'mn' }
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

/** Contains Cyrillic, which is how a Mongolian sentence is told from an English one. */
const CYRILLIC = /[А-Яа-яЁёӨөҮү]/

async function addAddress (app: any, manager: any, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { name: 'B. Ganbold', email: 'ceo@mobicom.mn', ...payload }
  })
}

/** The confirmation the template would write for this stored address. */
async function expectedVerification (app: any, id: string, language: 'mn' | 'en', invitedBy?: string) {
  const stored = await app.models.Recipient.findById(id).select('+verificationToken')
  const data = {
    name: stored!.name,
    organizationName: 'Alpha',
    invitedBy,
    language,
    appUrl: app.config.APP_URL,
    token: stored!.verificationToken!
  }
  return { subject: verificationSubject(data), text: verificationText(data) }
}

test('an address cannot be added without saying what its reader reads', async (t) => {
  const { app, manager } = await setup(t)
  const sent = capture(t)

  const missing = await addAddress(app, manager, { language: undefined })
  assert.strictEqual(missing.statusCode, 400)

  const unknown = await addAddress(app, manager, { language: 'fr' })
  assert.strictEqual(unknown.statusCode, 400)

  // Refused before anything was written or sent.
  assert.strictEqual(await app.models.Recipient.countDocuments(), 0)
  assert.strictEqual(sent.length, 0)
})

test('the confirmation is written in the language chosen for the address, and names who asked', async (t) => {
  const { app, manager } = await setup(t)
  const sent = capture(t)

  for (const language of ['mn', 'en'] as const) {
    const created = await addAddress(app, manager, { email: `${language}@mobicom.mn`, language })
    assert.strictEqual(created.statusCode, 201)
    assert.strictEqual(created.json().language, language)

    const message = sent.find((one) => one.to.includes(`${language}@mobicom.mn`))!
    const expected = await expectedVerification(app, created.json().id, language, manager.user.name)

    assert.strictEqual(message.subject, expected.subject)
    assert.strictEqual(message.text, expected.text)
    // Who asked, by name and by organization: an address nobody recognises
    // the sender of is one that ignores the message.
    assert.ok(message.text.includes(manager.user.name), message.text)
    assert.ok(message.text.includes('Alpha'), message.text)
    assert.ok(message.html!.includes(manager.user.name))
  }

  const [mongolian, english] = sent
  assert.notStrictEqual(mongolian.subject, english.subject)
  assert.match(mongolian.text, CYRILLIC)
  assert.doesNotMatch(english.text, CYRILLIC)
})

test('an inviter outside the organization is not named in the confirmation', async (t) => {
  const { app, manager } = await setup(t)
  const sent = capture(t)

  const outsider = await signIn(app, { org: 'Beta', role: 'manager', email: 'beta@example.com' })
  await app.models.User.updateOne({ _id: outsider.user._id }, { name: 'Somebody Else Entirely' })

  // Only reachable by a hand in the database, but the name printed must still
  // only ever be a colleague's.
  const recipient = await app.models.Recipient.create({
    orgId: manager.organization._id,
    name: 'B. Ganbold',
    email: 'ceo@mobicom.mn',
    language: 'en',
    status: 'pending',
    verificationToken: 'pending-token-long-enough-to-pass',
    unsubscribeToken: 'outsider-test-way-out-long-enough',
    addedBy: outsider.user._id
  })

  const resent = await app.inject({
    method: 'POST',
    url: `/api/recipients/${recipient._id}/resend`,
    headers: { authorization: `Bearer ${manager.token}` }
  })
  assert.strictEqual(resent.statusCode, 200)

  const [message] = sent
  const expected = await expectedVerification(app, recipient._id.toHexString(), 'en', undefined)

  assert.ok(!message.text.includes('Somebody Else Entirely'), message.text)
  assert.ok(!message.html!.includes('Somebody Else Entirely'))
  // Falls back to naming the organization alone.
  assert.strictEqual(message.text, expected.text)
})

test("changing an address's language changes what the next message is written in", async (t) => {
  const { app, manager } = await setup(t)
  const sent = capture(t)

  const created = await addAddress(app, manager, { language: 'mn' })
  const id = created.json().id

  const changed = await app.inject({
    method: 'PATCH',
    url: `/api/recipients/${id}`,
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { language: 'en' }
  })
  assert.strictEqual(changed.statusCode, 200)
  assert.strictEqual(changed.json().language, 'en')

  const refused = await app.inject({
    method: 'PATCH',
    url: `/api/recipients/${id}`,
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { language: 'fr' }
  })
  assert.strictEqual(refused.statusCode, 400)

  // Leaving it out of a rename leaves it as it is.
  const renamed = await app.inject({
    method: 'PATCH',
    url: `/api/recipients/${id}`,
    headers: { authorization: `Bearer ${manager.token}` },
    payload: { name: 'B. Ganbold Jr.' }
  })
  assert.strictEqual(renamed.json().language, 'en')

  await app.inject({
    method: 'POST',
    url: `/api/recipients/${id}/resend`,
    headers: { authorization: `Bearer ${manager.token}` }
  })

  const expected = await expectedVerification(app, id, 'en', manager.user.name)
  assert.strictEqual(sent.length, 2)
  assert.strictEqual(sent[1].subject, expected.subject)
  assert.doesNotMatch(sent[1].text, CYRILLIC)
})

test('the pages behind the links answer in the reader\'s language', async (t) => {
  const { app, manager } = await setup(t)
  capture(t)

  const answers: Record<string, { verified: string; unsubscribed: string }> = {}

  for (const language of ['mn', 'en'] as const) {
    const created = await addAddress(app, manager, { email: `${language}@mobicom.mn`, language })
    const stored = await app.models.Recipient
      .findById(created.json().id)
      .select('+verificationToken')

    const verified = await app.inject({ method: 'GET', url: `/api/recipients/verify/${stored!.verificationToken}` })
    assert.strictEqual(verified.statusCode, 200)

    const after = await app.models.Recipient.findById(created.json().id).select('+unsubscribeToken')
    const left = await app.inject({ method: 'GET', url: `/api/recipients/unsubscribe/${after!.unsubscribeToken}` })
    assert.strictEqual(left.statusCode, 200)

    answers[language] = { verified: verified.json().message, unsubscribed: left.json().message }
  }

  assert.match(answers.mn.verified, CYRILLIC)
  assert.match(answers.mn.unsubscribed, CYRILLIC)
  assert.doesNotMatch(answers.en.verified, CYRILLIC)
  assert.doesNotMatch(answers.en.unsubscribed, CYRILLIC)
  assert.notStrictEqual(answers.mn.verified, answers.mn.unsubscribed)
  assert.notStrictEqual(answers.en.verified, answers.en.unsubscribed)
})

test('an address stored before it had a language reads as Mongolian', async (t) => {
  const { app, manager, project } = await setup(t)
  const sent = capture(t)

  // Written past the model, the way a row from before the field looks.
  const { insertedId } = await app.models.Recipient.collection.insertOne({
    orgId: manager.organization._id,
    name: 'B. Ganbold',
    email: 'ceo@mobicom.mn',
    status: 'verified',
    verifiedAt: new Date(),
    unsubscribeToken: 'legacy-way-out-long-enough-to-pass',
    addedBy: manager.user._id,
    createdAt: new Date(),
    updatedAt: new Date()
  })

  const listed = await app.inject({
    method: 'GET',
    url: '/api/recipients',
    headers: { authorization: `Bearer ${manager.token}` }
  })
  assert.strictEqual(listed.json().items[0].language, 'mn')

  await app.models.AlertRule.create({
    orgId: manager.organization._id,
    trigger: 'health_changed',
    channel: 'log',
    recipients: { roles: [], userIds: [], recipientIds: [insertedId] },
    enabled: true
  })

  await dispatch(app, {
    orgId: manager.organization._id,
    projectId: project._id,
    trigger: 'health_changed',
    subject: 'health_changed:at_risk',
    status: 'at_risk',
    messages: {
      mn: { title: 'Монгол гарчиг', body: 'Монгол бие.' },
      en: { title: 'English title', body: 'English body.' }
    }
  })

  const [message] = sent
  assert.strictEqual(message.subject, 'Монгол гарчиг')
  assert.ok(message.text.endsWith(unsubscribeLink('mn', app.config.APP_URL, 'legacy-way-out-long-enough-to-pass').text))

  const left = await app.inject({ method: 'GET', url: '/api/recipients/unsubscribe/legacy-way-out-long-enough-to-pass' })
  assert.match(left.json().message, CYRILLIC)
})

test('a language the pages have no words for still answers, after the link has done its work', async (t) => {
  const { app, manager } = await setup(t)

  // Past the model's own check: only a row written straight to the database
  // could hold a language the application does not know.
  await app.models.Recipient.collection.insertOne({
    orgId: manager.organization._id,
    name: 'B. Ganbold',
    email: 'ceo@mobicom.mn',
    language: 'fr',
    status: 'pending',
    verificationToken: 'unknown-language-confirm-long-enough',
    verificationSentAt: new Date(),
    unsubscribeToken: 'unknown-language-leave-long-enough',
    addedBy: manager.user._id,
    createdAt: new Date(),
    updatedAt: new Date()
  })

  const verified = await app.inject({ method: 'GET', url: '/api/recipients/verify/unknown-language-confirm-long-enough' })
  assert.strictEqual(verified.statusCode, 200)
  assert.match(verified.json().message, CYRILLIC)
  assert.strictEqual((await app.models.Recipient.collection.findOne({ email: 'ceo@mobicom.mn' }))!.status, 'verified')

  const left = await app.inject({ method: 'GET', url: '/api/recipients/unsubscribe/unknown-language-leave-long-enough' })
  assert.strictEqual(left.statusCode, 200)
  assert.match(left.json().message, CYRILLIC)
})
