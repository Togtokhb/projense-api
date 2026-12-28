import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signUp, signIn } from '../../helper'

/**
 * The routes nobody is signed in for.
 *
 * On every other endpoint the token says who acted, and the hook reads it. Here
 * the answer only exists once the action has succeeded — or, for a failed
 * sign-in, not at all — so the service hands it back and the hook uses it.
 */
test('signing in names the person who did', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  await signUp(app, { org: 'Alpha', email: 'owner@example.com' })

  await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'owner@example.com', password: 'a-real-password-here' }
  })

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'auth.login' })

  assert.strictEqual(entry?.actor.kind, 'user')
  assert.strictEqual(entry?.actor.email, 'owner@example.com')
  assert.strictEqual(entry?.request.statusCode, 200)
})

test('a wrong password on a real account is recorded', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  await signUp(app, { org: 'Alpha', email: 'owner@example.com' })

  const refused = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'owner@example.com', password: 'not-the-password' }
  })
  assert.strictEqual(refused.statusCode, 401)

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'auth.login_failed' })

  // Somebody failing to get into a real account is the entry an administrator
  // most wants, and the one a hook on its own could never write.
  assert.strictEqual(entry?.resource.name, 'owner@example.com')
  assert.strictEqual(entry?.actor.kind, 'anonymous')
  assert.strictEqual(entry?.request.statusCode, 401)
})

test('an unknown address leaves nothing behind', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'nobody@example.com', password: 'whatever-it-was' }
  })

  // The reply is the same either way on purpose. An entry per address tried
  // would hand an administrator the list the reply refuses to give.
  await app.auditSettled()
  assert.strictEqual(await app.models.AuditLog.countDocuments(), 0)
})

test('signing out says who left', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  await app.inject({ method: 'POST', url: '/api/auth/logout', headers: admin.headers })

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'auth.logout' })

  assert.strictEqual(entry?.actor.userId?.toHexString(), admin.user._id.toHexString())
  // Named, not numbered. The token carries an id and a role but no address, so
  // without a lookup the record of somebody leaving reads as an identifier
  // while the record of them arriving reads as a person.
  assert.strictEqual(entry?.actor.email, admin.user.email)
  assert.strictEqual(entry?.resource.id?.toHexString(), admin.user._id.toHexString())
  assert.strictEqual(entry?.resource.name, admin.user.email)
})

test('a session that had already expired still clears, and records nobody', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  const cleared = await app.inject({ method: 'POST', url: '/api/auth/logout' })

  // Clearing the cookie must work without a readable token; there is simply
  // nobody to name.
  assert.strictEqual(cleared.statusCode, 200)
  await app.auditSettled()
  assert.strictEqual(await app.models.AuditLog.countDocuments({ action: 'auth.logout' }), 0)
})

test('a reset asked for an unknown address leaves nothing behind', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  const replied = await app.inject({
    method: 'POST',
    url: '/api/auth/forgot-password',
    payload: { email: 'nobody@example.com' }
  })

  assert.strictEqual(replied.statusCode, 200)
  await app.auditSettled()
  assert.strictEqual(await app.models.AuditLog.countDocuments(), 0)
})

test('an organization records how it came into being', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  await signUp(app, { org: 'Alpha', email: 'owner@example.com' })

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'organization.created' })

  // The first entry an organization ever has. There is no route that creates
  // one, so without this the only record would be the row itself.
  assert.strictEqual(entry?.resource.type, 'organization')
  assert.strictEqual(entry?.resource.name, 'Alpha')
  assert.strictEqual(entry?.actor.email, 'owner@example.com')
  assert.strictEqual(entry?.actor.role, 'admin')
})

test('a reader leaving is recorded as the reader, not as nobody', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const added = await app.inject({
    method: 'POST',
    url: '/api/recipients',
    headers: admin.headers,
    payload: { name: 'Б. Ганбаатар', email: 'ganbaatar@example.mn', language: 'mn' }
  })
  const id = JSON.parse(added.payload).id

  const recipient = await app.models.Recipient
    .findById(id)
    .select('+unsubscribeToken')

  const left = await app.inject({
    method: 'GET',
    url: `/api/recipients/unsubscribe/${recipient!.unsubscribeToken}`
  })
  assert.strictEqual(left.statusCode, 200)

  await app.auditSettled()

  const entry = await app.models.AuditLog.findOne({ action: 'recipient.unsubscribed' })

  // Nothing else in the system records a reader leaving, and a GET is the only
  // shape the link in an email can take.
  assert.strictEqual(entry?.actor.kind, 'recipient')
  assert.strictEqual(entry?.actor.email, 'ganbaatar@example.mn')
  assert.strictEqual(entry?.resource.name, 'Б. Ганбаатар')
})
