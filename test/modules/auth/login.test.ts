import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, sessionToken, signUp } from '../../helper'

const account = {
  org: 'Projense Demo',
  name: 'Demo User',
  email: 'demo@example.com',
  password: 'a-sufficiently-long-password'
}

test('login returns a token for valid credentials', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  await signUp(app, account)

  const res = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'DEMO@example.com', password: account.password }
  })

  assert.strictEqual(res.statusCode, 200)
  const body = JSON.parse(res.payload)
  // Not in the body: a token there is captured by anything that logs a
  // response. The cookie is what carries it.
  assert.strictEqual(body.token, undefined)
  assert.strictEqual(body.user.email, 'demo@example.com')

  const decoded = app.jwt.verify(sessionToken(res)) as
    { sub: string; orgId: string; role: string }
  assert.strictEqual(decoded.role, 'admin')
  assert.ok(decoded.orgId)
})

test('login rejects a wrong password', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  await signUp(app, account)

  const res = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: account.email, password: 'wrong-but-long-enough-password' }
  })

  assert.strictEqual(res.statusCode, 401)
  assert.strictEqual(JSON.parse(res.payload).message, 'Invalid email or password')
})

test('login gives the same answer for an unknown account', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  const res = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'nobody@example.com', password: 'a-sufficiently-long-password' }
  })

  assert.strictEqual(res.statusCode, 401)
  assert.strictEqual(JSON.parse(res.payload).message, 'Invalid email or password')
})

test('login rejects a disabled account without revealing why', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  await signUp(app, account)
  await app.models.User.updateOne({ email: account.email }, { status: 'disabled' })

  const res = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: account.email, password: account.password }
  })

  assert.strictEqual(res.statusCode, 401)
  assert.strictEqual(JSON.parse(res.payload).message, 'Invalid email or password')
})

test('login records lastLoginAt', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  await signUp(app, account)

  await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: account.email, password: account.password }
  })

  const user = await app.models.User.findOne({ email: account.email })
  assert.ok(user?.lastLoginAt instanceof Date)
})
