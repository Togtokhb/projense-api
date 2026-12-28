import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, sessionToken, signIn, signUp } from '../../helper'

const account = {
  org: 'Projense QA',
  name: 'QA User',
  email: 'qa@example.com',
  password: 'a-sufficiently-long-password'
}

async function registeredToken (app: any) {
  return sessionToken(await signUp(app, account))
}

test('me returns the authenticated user', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const token = await registeredToken(app)

  const res = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${token}` }
  })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  assert.strictEqual(body.email, account.email)
  assert.strictEqual(body.role, 'admin')
  assert.strictEqual(body.organization.name, account.org)
})

test('me rejects a request without a token', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  const res = await app.inject({ url: '/api/auth/me' })

  assert.strictEqual(res.statusCode, 401)
})

test('me rejects a token signed with another secret', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  const res = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.invalid-signature' }
  })

  assert.strictEqual(res.statusCode, 401)
})

test('me rejects a token belonging to a disabled account', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const token = await registeredToken(app)
  await app.models.User.updateOne({ email: account.email }, { status: 'disabled' })

  const res = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${token}` }
  })

  assert.strictEqual(res.statusCode, 401)
})

test('a role taken away applies at once, not when the token expires', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const created = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Before demotion' }
  })
  assert.strictEqual(created.statusCode, 201)

  // Demoted after the token was issued. The token still says "admin" and stays
  // valid for hours, so the stored role has to be the one that counts.
  await app.models.User.updateOne({ _id: admin.user._id }, { role: 'viewer' })

  const after = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'After demotion' }
  })
  assert.strictEqual(after.statusCode, 403)

  // Reading is still allowed, so the token itself is not rejected — only the
  // privilege it claimed.
  assert.strictEqual((await app.inject({ url: '/api/projects', headers: admin.headers })).statusCode, 200)
})

test('a role this application does not recognise is no role at all', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  // Left behind by a schema change, a half-run migration, or an edit to the
  // database. `owner` was a real role here until it was removed.
  await app.models.User.collection.updateOne(
    { _id: admin.user._id },
    { $set: { role: 'owner' } }
  )

  // The dangerous reading is the other one: `ROLES.indexOf` answers -1, which
  // is lower than every requirement, so an unknown role taken at face value
  // would open every route rather than none.
  //
  // `/auth/me` is in the list on purpose: it needs a session but no particular
  // role, so a check that lived in `authorize` would miss it entirely.
  for (const url of ['/api/users', '/api/projects', '/api/integrations', '/api/auth/me']) {
    assert.strictEqual((await app.inject({ url, headers: admin.headers })).statusCode, 401, url)
  }

  const wrote = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Should not exist' }
  })
  assert.strictEqual(wrote.statusCode, 401)
  assert.strictEqual(await app.models.Project.countDocuments({ name: 'Should not exist' }), 0)
})

test('an account that is disabled stops working immediately', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const user = await signIn(app, { org: 'Alpha', role: 'manager' })

  await app.models.User.updateOne({ _id: user.user._id }, { status: 'disabled' })

  // Every route, not only /auth/me: revoking access has to take effect for a
  // token that is still within its lifetime.
  for (const url of ['/api/projects', '/api/integrations', '/api/auth/me']) {
    assert.strictEqual((await app.inject({ url, headers: user.headers })).statusCode, 401, url)
  }
})

test('me says which language the person reads', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const token = await registeredToken(app)

  const me = () => app.inject({ url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } })

  // Nobody has said otherwise.
  assert.strictEqual(JSON.parse((await me()).payload).language, 'mn')

  await app.models.User.updateOne({ email: account.email }, { language: 'en' })
  assert.strictEqual(JSON.parse((await me()).payload).language, 'en')
})
