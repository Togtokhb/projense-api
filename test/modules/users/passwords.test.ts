import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, sessionToken, signUp } from '../../helper'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelMessage } from '../../../src/modules/mail/types'
import { DEFAULT_LANGUAGE, LANGUAGES } from '../../../src/shared/language'
import { passwordResetSubject } from '../../../src/modules/mail/templates/password-reset'

const PASSWORD = 'the-original-password'

/**
 * A real account, created the way a person creates one.
 *
 * These tests are about passwords, so the account has to have one that was
 * actually hashed — the token-based helper skips that.
 */
async function setup (t: any) {
  const app = await build(t, { RESEND_API_KEY: 're_test_key' })
  await resetDatabase(app)

  const sent: ChannelMessage[] = []
  const original = CHANNELS.email.send
  CHANNELS.email.send = async (message) => { sent.push(message) }
  t.after(() => { CHANNELS.email.send = original })

  const registered = await signUp(app, {
    org: 'Alpha',
    name: 'B. Ganbold',
    email: 'ganbold@alpha.mn',
    password: PASSWORD
  })

  // The session arrives as a cookie; the body carries only the user.
  const session = { token: sessionToken(registered), user: registered.json().user }

  const forgot = (email: string) => app.inject({
    url: '/api/auth/forgot-password',
    method: 'POST',
    payload: { email }
  })

  const linkFrom = (message: ChannelMessage) => {
    const match = message.text.match(/\/reset-password\/([\w-]+)/)
    assert.ok(match, 'expected a reset link in the message')

    return match![1]
  }

  const login = (password: string) => app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'ganbold@alpha.mn', password }
  })

  return { app, session, sent, forgot, linkFrom, login }
}

test('a reset link sets a new password and signs the person in', async (t) => {
  const { app, sent, forgot, linkFrom, login } = await setup(t)

  const asked = await forgot('ganbold@alpha.mn')
  assert.strictEqual(asked.statusCode, 200)
  assert.strictEqual(sent.length, 1)

  const token = linkFrom(sent[0])

  const page = await app.inject({ url: `/api/auth/reset-password/${token}` })
  assert.strictEqual(page.json().email, 'ganbold@alpha.mn')

  const reset = await app.inject({
    url: `/api/auth/reset-password/${token}`,
    method: 'POST',
    payload: { password: 'a-brand-new-password' }
  })
  assert.strictEqual(reset.statusCode, 200)
  assert.ok(sessionToken(reset))

  assert.strictEqual((await login('a-brand-new-password')).statusCode, 200)
  assert.strictEqual((await login(PASSWORD)).statusCode, 401)
})

test('the same answer whether or not the address has an account', async (t) => {
  const { sent, forgot } = await setup(t)

  const known = await forgot('ganbold@alpha.mn')
  const unknown = await forgot('nobody-here@example.com')

  // A different answer turns this into a way of asking which of ten thousand
  // work addresses belong to people here.
  assert.strictEqual(known.statusCode, unknown.statusCode)
  assert.deepStrictEqual(known.json(), unknown.json())

  // Only the real one produces a message.
  assert.strictEqual(sent.length, 1)
})

test('a reset ends the sessions that were already open', async (t) => {
  const { app, session, sent, forgot, linkFrom } = await setup(t)

  const before = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${session.token}` }
  })
  assert.strictEqual(before.statusCode, 200)

  await forgot('ganbold@alpha.mn')
  const reset = await app.inject({
    url: `/api/auth/reset-password/${linkFrom(sent[0])}`,
    method: 'POST',
    payload: { password: 'a-brand-new-password' }
  })

  // A reset asked for because somebody else got in has to remove them, not
  // merely add a second way in.
  const after = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${session.token}` }
  })
  assert.strictEqual(after.statusCode, 401)

  // The session handed back by the reset itself keeps working.
  const fresh = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${sessionToken(reset)}` }
  })
  assert.strictEqual(fresh.statusCode, 200)
})

test('a reset link works once, and a second link retires the first', async (t) => {
  const { app, sent, forgot, linkFrom } = await setup(t)

  await forgot('ganbold@alpha.mn')
  const first = linkFrom(sent[0])

  await forgot('ganbold@alpha.mn')
  const second = linkFrom(sent[1])

  assert.notStrictEqual(first, second)
  assert.strictEqual((await app.inject({ url: `/api/auth/reset-password/${first}` })).statusCode, 404)

  const used = await app.inject({
    url: `/api/auth/reset-password/${second}`,
    method: 'POST',
    payload: { password: 'a-brand-new-password' }
  })
  assert.strictEqual(used.statusCode, 200)

  const again = await app.inject({
    url: `/api/auth/reset-password/${second}`,
    method: 'POST',
    payload: { password: 'somebody-elses-choice' }
  })
  assert.strictEqual(again.statusCode, 404)
})

test('a reset link expires after an hour', async (t) => {
  const { app, sent, forgot, linkFrom } = await setup(t)

  await forgot('ganbold@alpha.mn')
  const token = linkFrom(sent[0])

  const [record] = await app.models.AuthToken.find({ purpose: 'password_reset' })
  // Asked for and acted on within minutes; anything longer is a window.
  const lifetime = record.expiresAt.getTime() - record.createdAt.getTime()
  assert.ok(Math.abs(lifetime - 60 * 60 * 1000) < 5000, `lifetime was ${lifetime}ms`)

  await app.models.AuthToken.updateOne({ _id: record._id }, { expiresAt: new Date(Date.now() - 1) })

  const response = await app.inject({
    url: `/api/auth/reset-password/${token}`,
    method: 'POST',
    payload: { password: 'a-brand-new-password' }
  })
  assert.strictEqual(response.statusCode, 410)
})

test('an invited account gets no reset link, and is not told so', async (t) => {
  const { app, session, sent, forgot } = await setup(t)

  const invited = await app.inject({
    url: '/api/users',
    method: 'POST',
    headers: { authorization: `Bearer ${session.token}` },
    payload: { name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' }
  })
  assert.strictEqual(invited.statusCode, 201)
  sent.length = 0

  const asked = await forgot('sarnai@alpha.mn')

  // There is no password to reset, and the invitation is the way in. The answer
  // says nothing either way.
  assert.strictEqual(asked.statusCode, 200)
  assert.strictEqual(sent.length, 0)
  assert.strictEqual(await app.models.AuthToken.countDocuments({ purpose: 'password_reset' }), 0)
})

test('a closed account cannot be reopened with a reset', async (t) => {
  const { app, session, sent, forgot } = await setup(t)

  await app.models.User.updateOne({ email: 'ganbold@alpha.mn' }, { status: 'disabled' })

  const asked = await forgot('ganbold@alpha.mn')

  assert.strictEqual(asked.statusCode, 200)
  assert.strictEqual(sent.length, 0)
  assert.ok(session)
})

test('changing a password needs the current one', async (t) => {
  const { app, session, login } = await setup(t)
  const headers = { authorization: `Bearer ${session.token}` }

  const wrong = await app.inject({
    url: '/api/auth/change-password',
    method: 'POST',
    headers,
    payload: { currentPassword: 'not-the-right-one', password: 'a-brand-new-password' }
  })

  // A token somebody else is holding must not be enough to take the account
  // away from its owner.
  assert.strictEqual(wrong.statusCode, 401)
  assert.strictEqual((await login(PASSWORD)).statusCode, 200)

  const changed = await app.inject({
    url: '/api/auth/change-password',
    method: 'POST',
    headers,
    payload: { currentPassword: PASSWORD, password: 'a-brand-new-password' }
  })
  assert.strictEqual(changed.statusCode, 200)

  assert.strictEqual((await login('a-brand-new-password')).statusCode, 200)
  assert.strictEqual((await login(PASSWORD)).statusCode, 401)

  // The old session goes with the old password; the response carries a new one.
  assert.strictEqual((await app.inject({ url: '/api/auth/me', headers })).statusCode, 401)
  const fresh = { authorization: `Bearer ${sessionToken(changed)}` }
  assert.strictEqual((await app.inject({ url: '/api/auth/me', headers: fresh })).statusCode, 200)
})

test('a short password is refused everywhere it can be set', async (t) => {
  const { app, session, sent, forgot, linkFrom } = await setup(t)

  const changed = await app.inject({
    url: '/api/auth/change-password',
    method: 'POST',
    headers: { authorization: `Bearer ${session.token}` },
    payload: { currentPassword: PASSWORD, password: 'short' }
  })
  assert.strictEqual(changed.statusCode, 400)

  await forgot('ganbold@alpha.mn')
  const reset = await app.inject({
    url: `/api/auth/reset-password/${linkFrom(sent[0])}`,
    method: 'POST',
    payload: { password: 'short' }
  })
  assert.strictEqual(reset.statusCode, 400)
})

test('setting a password spends any other reset link in the inbox', async (t) => {
  const { app, session, sent, forgot, linkFrom } = await setup(t)

  await forgot('ganbold@alpha.mn')
  const outstanding = linkFrom(sent[0])

  await app.inject({
    url: '/api/auth/change-password',
    method: 'POST',
    headers: { authorization: `Bearer ${session.token}` },
    payload: { currentPassword: PASSWORD, password: 'a-brand-new-password' }
  })

  // Somebody who has just chosen a password should not have an older way to
  // change it sitting in their mail.
  const still = await app.inject({ url: `/api/auth/reset-password/${outstanding}` })
  assert.strictEqual(still.statusCode, 404)
})

test('a reset goes out in the default language, nobody having said otherwise', async (t) => {
  const { sent, forgot } = await setup(t)

  await forgot('ganbold@alpha.mn')

  // Nobody has stated what this person reads, so the account holds the
  // default. See `DEFAULT_LANGUAGE`.
  const message = sent[sent.length - 1]
  const other = LANGUAGES.find((language) => language !== DEFAULT_LANGUAGE)!

  assert.strictEqual(message.subject, passwordResetSubject(DEFAULT_LANGUAGE))
  // Asserted against the constant rather than against "English", so moving the
  // default is a decision somebody makes rather than a test somebody deletes.
  assert.notStrictEqual(message.subject, passwordResetSubject(other))
})

test('a reset goes out in the language stored on the person', async (t) => {
  const { app, sent, forgot } = await setup(t)

  await app.models.User.updateOne({ email: 'ganbold@alpha.mn' }, { language: 'en' })
  await forgot('ganbold@alpha.mn')

  const message = sent[sent.length - 1]
  assert.strictEqual(message.subject, passwordResetSubject('en'))
  assert.notStrictEqual(passwordResetSubject('en'), passwordResetSubject('mn'))
})
