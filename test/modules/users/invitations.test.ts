import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, sessionToken, signIn } from '../../helper'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelMessage } from '../../../src/modules/mail/types'
import { hashToken } from '../../../src/modules/users/auth-token.model'
import { invitationSubject } from '../../../src/modules/mail/templates/invitation'

/**
 * The messages the channel was handed.
 *
 * The link is the only place the token ever exists — it is not stored and not
 * returned — so reading it out of the message is how a test follows an
 * invitation the way a person would.
 */
function capture (t: any): ChannelMessage[] {
  const sent: ChannelMessage[] = []
  const original = CHANNELS.email.send

  // The email channel, not the log one: with a key configured that is what
  // resolves, and stubbing it is what keeps the test off the network.
  CHANNELS.email.send = async (message) => { sent.push(message) }
  t.after(() => { CHANNELS.email.send = original })

  return sent
}

function linkFrom (message: ChannelMessage): string {
  const match = message.text.match(/\/invite\/([\w-]+)/)
  assert.ok(match, 'expected an invitation link in the message')

  return match![1]
}

/**
 * An app whose email channel counts as configured.
 *
 * Without a key the channel falls back to the log, and an invitation nobody
 * receives is refused — which is the behaviour a separate test covers.
 */
async function setup (t: any) {
  const app = await build(t, { RESEND_API_KEY: 're_test_key' })
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const sent = capture(t)

  const invite = (payload: Record<string, unknown>, headers = admin.headers) =>
    app.inject({ url: '/api/users', method: 'POST', headers, payload })

  return { app, admin, sent, invite }
}

test('an invitation creates an account nobody can sign in to yet', async (t) => {
  const { app, sent, invite } = await setup(t)

  const created = await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'manager' })

  assert.strictEqual(created.statusCode, 201)
  assert.strictEqual(created.json().user.status, 'invited')
  assert.strictEqual(created.json().invitationSent, true)

  const stored = await app.models.User.findById(created.json().user.id).select('+passwordHash')
  // No password is created here, so there is none for anybody to be told.
  assert.strictEqual(stored!.passwordHash, undefined)

  const login = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'sarnai@alpha.mn', password: 'anything-at-all-here' }
  })
  assert.strictEqual(login.statusCode, 401)

  assert.strictEqual(sent.length, 1)
  assert.match(sent[0].text, /\/invite\//)
})

test('the token is never stored, only its hash', async (t) => {
  const { app, sent, invite } = await setup(t)

  await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })
  const token = linkFrom(sent[0])

  const [record] = await app.models.AuthToken.find({})

  // A copy of the database must not be a set of keys to every account in it.
  assert.notStrictEqual(record.tokenHash, token)
  assert.strictEqual(record.tokenHash, hashToken(token))
  assert.strictEqual(JSON.stringify(record.toObject()).includes(token), false)
})

test('following the link sets a password and signs the person in', async (t) => {
  const { app, sent, invite } = await setup(t)

  await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'manager' })
  const token = linkFrom(sent[0])

  const page = await app.inject({ url: `/api/auth/invitation/${token}` })
  assert.strictEqual(page.statusCode, 200)
  assert.strictEqual(page.json().organizationName, 'Alpha')
  assert.strictEqual(page.json().role, 'manager')

  const accepted = await app.inject({
    url: `/api/auth/invitation/${token}`,
    method: 'POST',
    payload: { password: 'a-password-of-their-own' }
  })

  assert.strictEqual(accepted.statusCode, 200)
  // Signed in on the spot: they have just proved the address is theirs and
  // chosen the password, which is more than a sign-in establishes.
  assert.ok(sessionToken(accepted))
  assert.strictEqual(accepted.json().user.role, 'manager')

  const me = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${sessionToken(accepted)}` }
  })
  assert.strictEqual(me.statusCode, 200)

  const login = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'sarnai@alpha.mn', password: 'a-password-of-their-own' }
  })
  assert.strictEqual(login.statusCode, 200)
})

test('a link works once', async (t) => {
  const { app, sent, invite } = await setup(t)

  await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })
  const token = linkFrom(sent[0])

  const first = await app.inject({
    url: `/api/auth/invitation/${token}`,
    method: 'POST',
    payload: { password: 'a-password-of-their-own' }
  })
  assert.strictEqual(first.statusCode, 200)

  const second = await app.inject({
    url: `/api/auth/invitation/${token}`,
    method: 'POST',
    payload: { password: 'somebody-elses-choice' }
  })
  assert.strictEqual(second.statusCode, 404)
})

test('an expired link says so, rather than pretending it never existed', async (t) => {
  const { app, sent, invite } = await setup(t)

  await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })
  const token = linkFrom(sent[0])

  await app.models.AuthToken.updateOne({}, { expiresAt: new Date(Date.now() - 1000) })

  // The remedy is a new link, not a closer look at the one they have.
  const response = await app.inject({
    url: `/api/auth/invitation/${token}`,
    method: 'POST',
    payload: { password: 'a-password-of-their-own' }
  })
  assert.strictEqual(response.statusCode, 410)
})

test('inviting again retires the earlier link', async (t) => {
  const { app, admin, sent, invite } = await setup(t)

  const created = await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })
  const first = linkFrom(sent[0])

  const again = await app.inject({
    url: `/api/users/${created.json().user.id}/reinvite`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(again.statusCode, 200)

  const second = linkFrom(sent[1])
  assert.notStrictEqual(first, second)

  // Usually the first message was lost. If it was forwarded instead, it should
  // stop opening the door.
  assert.strictEqual((await app.inject({ url: `/api/auth/invitation/${first}` })).statusCode, 404)
  assert.strictEqual((await app.inject({ url: `/api/auth/invitation/${second}` })).statusCode, 200)
  assert.strictEqual(await app.models.AuthToken.countDocuments(), 1)
})

test('somebody who has already joined cannot be re-invited', async (t) => {
  const { app, admin, sent, invite } = await setup(t)

  const created = await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })
  await app.inject({
    url: `/api/auth/invitation/${linkFrom(sent[0])}`,
    method: 'POST',
    payload: { password: 'a-password-of-their-own' }
  })

  const again = await app.inject({
    url: `/api/users/${created.json().user.id}/reinvite`,
    method: 'POST',
    headers: admin.headers
  })

  assert.strictEqual(again.statusCode, 409)
})

test('an address that already has an account is refused', async (t) => {
  const { invite } = await setup(t)

  await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })
  const again = await invite({ name: 'Someone else', email: 'SARNAI@alpha.mn', role: 'admin' })

  // Addresses are unique across the product, so this also covers somebody who
  // belongs to another organization.
  assert.strictEqual(again.statusCode, 409)
})

test('without email configured nothing is created', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const refused = await app.inject({
    url: '/api/users',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' }
  })

  // An account nobody can be told about is worse than a refusal: it looks as
  // though the invitation went out.
  assert.strictEqual(refused.statusCode, 503)
  assert.strictEqual(await app.models.User.countDocuments({ email: 'sarnai@alpha.mn' }), 0)
})

/** The subject the template writes for an invitation to Alpha in one language. */
function subjectIn (language: 'mn' | 'en') {
  return invitationSubject({
    name: '',
    organizationName: 'Alpha',
    invitedBy: '',
    roleLabel: '',
    language,
    appUrl: '',
    token: ''
  })
}

test('an invitation goes out in the language chosen for the person', async (t) => {
  const { sent, invite } = await setup(t)

  const created = await invite({ name: 'J. Smith', email: 'smith@alpha.mn', role: 'viewer', language: 'en' })

  assert.strictEqual(created.statusCode, 201)
  assert.strictEqual(created.json().user.language, 'en')
  assert.strictEqual(sent[0].subject, subjectIn('en'))
  assert.notStrictEqual(subjectIn('en'), subjectIn('mn'))
})

test('nobody having said otherwise, an invitation goes out in Mongolian', async (t) => {
  const { app, sent, invite } = await setup(t)

  const created = await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' })

  assert.strictEqual(created.json().user.language, 'mn')
  assert.strictEqual(sent[0].subject, subjectIn('mn'))
  assert.strictEqual((await app.models.User.findById(created.json().user.id))!.language, 'mn')
})

test('a language nobody writes in is refused, and nobody is invited', async (t) => {
  const { app, sent, invite } = await setup(t)

  const refused = await invite({ name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer', language: 'fr' })

  assert.strictEqual(refused.statusCode, 400)
  assert.strictEqual(await app.models.User.countDocuments({ email: 'sarnai@alpha.mn' }), 0)
  assert.strictEqual(sent.length, 0)
})

test('an administrator can change what somebody reads, and the next invitation uses it', async (t) => {
  const { app, admin, sent, invite } = await setup(t)

  const created = await invite({ name: 'J. Smith', email: 'smith@alpha.mn', role: 'viewer' })
  const id = created.json().user.id

  const changed = await app.inject({
    url: `/api/users/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { language: 'en' }
  })
  assert.strictEqual(changed.statusCode, 200)
  assert.strictEqual(changed.json().language, 'en')

  const refused = await app.inject({
    url: `/api/users/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { language: 'fr' }
  })
  assert.strictEqual(refused.statusCode, 400)

  await app.inject({ url: `/api/users/${id}/reinvite`, method: 'POST', headers: admin.headers })

  assert.strictEqual(sent[0].subject, subjectIn('mn'))
  assert.strictEqual(sent[1].subject, subjectIn('en'))

  const listed = await app.inject({ url: '/api/users', headers: admin.headers })
  const smith = listed.json().items.find((user: any) => user.id === id)
  assert.strictEqual(smith.language, 'en')
})
