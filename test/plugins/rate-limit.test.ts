import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn, signUp } from '../helper'

const account = {
  org: 'Rate Limited',
  name: 'Demo User',
  email: 'demo@example.com',
  password: 'a-sufficiently-long-password'
}

async function setup (t: any) {
  // The only place the limits are on: everywhere else they would fight with
  // tests that sign in dozens of times.
  const app = await build(t, { RATE_LIMIT_ENABLED: 'true' })
  await resetDatabase(app)
  return app
}

test('signing in repeatedly is refused before it can exhaust the machine', async (t) => {
  const app = await setup(t)
  await signUp(app, account)

  const attempt = () => app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: account.email, password: 'wrong-but-long-enough-password' }
  })

  // Each attempt costs an argon2 hash — about 19 MB and real CPU time, on the
  // miss path as well as the hit.
  const codes: number[] = []
  for (let i = 0; i < 12; i++) codes.push((await attempt()).statusCode)

  assert.ok(codes.includes(429), `expected a refusal, got ${[...new Set(codes)].join(',')}`)
  assert.strictEqual(codes.filter((code) => code === 401).length, 10)
})

test('asking for a reset link repeatedly is refused', async (t) => {
  const app = await setup(t)

  const codes: number[] = []
  for (let i = 0; i < 7; i++) {
    const res = await app.inject({
      url: '/api/auth/forgot-password',
      method: 'POST',
      payload: { email: `user-${i}@example.com` }
    })
    codes.push(res.statusCode)
  }

  // The tightest limit in the application, because this is the only route that
  // sends mail to an address the caller chose: unbounded, it is a way to have
  // Projense deliver somebody else's post.
  assert.ok(codes.includes(429))
  assert.strictEqual(codes.filter((code) => code === 200).length, 5)
})

test('a successful sign-in still works within the limit', async (t) => {
  const app = await setup(t)
  await signUp(app, account)

  const res = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: account.email, password: account.password }
  })

  assert.strictEqual(res.statusCode, 200)
})

test('callers behind a trusted proxy are limited separately, and a forged header does not reset the count', async (t) => {
  // inject connects from 127.0.0.1, which stands in for the proxy.
  const app = await build(t, { RATE_LIMIT_ENABLED: 'true', TRUST_PROXY: '127.0.0.1' })
  await resetDatabase(app)

  const reset = (forwarded: string) => app.inject({
    url: '/api/auth/forgot-password',
    method: 'POST',
    headers: { 'x-forwarded-for': forwarded },
    payload: { email: 'someone@example.com' }
  })

  const codes: number[] = []
  for (let i = 0; i < 7; i++) codes.push((await reset(`10.9.9.${i}, 203.0.113.1`)).statusCode)

  assert.ok(codes.includes(429), 'rotating the leading entry escaped the limit')
  assert.strictEqual((await reset('203.0.113.2')).statusCode, 200)
})

test('adding report addresses repeatedly is refused', async (t) => {
  const app = await setup(t)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  // Each address added is mailed at once, to an address the caller chose.
  const codes: number[] = []
  for (let i = 0; i < 22; i++) {
    const res = await app.inject({
      url: '/api/recipients',
      method: 'POST',
      headers: { authorization: `Bearer ${manager.token}` },
      payload: { name: `Reader ${i}`, email: `reader-${i}@example.com`, language: 'mn' }
    })
    codes.push(res.statusCode)
  }

  assert.ok(codes.includes(429))
  assert.strictEqual(codes.filter((code) => code === 201).length, 20)
})
