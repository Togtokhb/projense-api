import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signUp } from '../helper'
import { SESSION_COOKIE } from '../../src/plugins/auth'

const PASSWORD = 'the-original-password'

/**
 * A registered account, and the two ways a caller can carry its session.
 *
 * The interface holds a cookie it cannot read; a script sends a header. Both
 * have to work, and neither needs to know about the other.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)

  const registered = await signUp(app, {
    org: 'Alpha',
    name: 'B. Ganbold',
    email: 'ganbold@alpha.mn',
    password: PASSWORD
  })

  const login = () => app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'ganbold@alpha.mn', password: PASSWORD }
  })

  return { app, registered, login }
}

function sessionCookie (response: any) {
  const cookie = response.cookies.find((entry: any) => entry.name === SESSION_COOKIE)
  assert.ok(cookie, 'expected a session cookie')

  return cookie
}

test('signing in sets a cookie the page cannot read', async (t) => {
  const { login } = await setup(t)

  const cookie = sessionCookie(await login())

  // HttpOnly is the whole point: a script injected into the page can act while
  // it runs, but it cannot take the token away with it.
  assert.strictEqual(cookie.httpOnly, true)
  // Lax keeps the cookie off a cross-site POST, which is what a forged request
  // would be, while still arriving when somebody follows a link from an email.
  assert.strictEqual(cookie.sameSite?.toLowerCase(), 'lax')
  assert.strictEqual(cookie.path, '/')
  assert.ok(cookie.value.length > 0)
})

test('the cookie and the token expire together', async (t) => {
  const { app, login } = await setup(t)

  const cookie = sessionCookie(await login())
  const [amount, unit] = [Number(app.config.JWT_EXPIRES_IN.slice(0, -1)), app.config.JWT_EXPIRES_IN.slice(-1)]
  const seconds = amount * ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[unit]

  // A cookie that outlives its token leaves somebody looking signed in while
  // every request fails; one that dies first signs them out early.
  assert.strictEqual(cookie.maxAge, seconds)
})

test('a request carrying only the cookie is authenticated', async (t) => {
  const { app, login } = await setup(t)
  const cookie = sessionCookie(await login())

  const me = await app.inject({
    url: '/api/auth/me',
    cookies: { [SESSION_COOKIE]: cookie.value }
  })

  assert.strictEqual(me.statusCode, 200)
  assert.strictEqual(me.json().email, 'ganbold@alpha.mn')
})

test('a request carrying only the header is authenticated', async (t) => {
  const { app, login } = await setup(t)
  const token = sessionCookie(await login()).value

  // The header path still works: a script that mints or is given a token does
  // not need a cookie jar.
  const me = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${token}` }
  })

  assert.strictEqual(me.statusCode, 200)
})

test('every route that hands out a session sets the cookie', async (t) => {
  const { app, registered, login } = await setup(t)

  // Registering.
  sessionCookie(registered)
  // Signing in.
  const cookie = sessionCookie(await login())

  // Changing a password. This one matters most: the change makes the old token
  // invalid, so a reply that did not replace the cookie would sign somebody out
  // for changing their own password.
  const changed = await app.inject({
    url: '/api/auth/change-password',
    method: 'POST',
    cookies: { [SESSION_COOKIE]: cookie.value },
    payload: { currentPassword: PASSWORD, password: 'a-brand-new-password' }
  })
  assert.strictEqual(changed.statusCode, 200)

  const replaced = sessionCookie(changed)
  assert.notStrictEqual(replaced.value, cookie.value)

  const still = await app.inject({
    url: '/api/auth/me',
    cookies: { [SESSION_COOKIE]: replaced.value }
  })
  assert.strictEqual(still.statusCode, 200)

  // The one it replaced is finished.
  const old = await app.inject({
    url: '/api/auth/me',
    cookies: { [SESSION_COOKIE]: cookie.value }
  })
  assert.strictEqual(old.statusCode, 401)
})

test('signing out removes the browser\'s copy', async (t) => {
  const { app, login } = await setup(t)
  const cookie = sessionCookie(await login())

  const out = await app.inject({
    url: '/api/auth/logout',
    method: 'POST',
    cookies: { [SESSION_COOKIE]: cookie.value }
  })

  assert.strictEqual(out.statusCode, 200)
  assert.strictEqual(sessionCookie(out).value, '')

  // Reachable without a valid session: somebody whose token has already
  // expired still wants the cookie gone.
  const expired = await app.inject({ url: '/api/auth/logout', method: 'POST' })
  assert.strictEqual(expired.statusCode, 200)
})

test('a mutation from an unknown origin is refused', async (t) => {
  const { app, login } = await setup(t)
  const cookie = sessionCookie(await login())
  const session = { [SESSION_COOKIE]: cookie.value }

  const forged = await app.inject({
    url: '/api/projects',
    method: 'POST',
    cookies: session,
    headers: { origin: 'https://not-projense.example' },
    payload: { name: 'A project somebody else asked for' }
  })

  // SameSite=Lax already keeps the cookie off a cross-site POST. This is the
  // same rule stated on the server, where it does not depend on the browser.
  assert.strictEqual(forged.statusCode, 403)

  const own = await app.inject({
    url: '/api/projects',
    method: 'POST',
    cookies: session,
    headers: { origin: 'http://localhost:80', host: 'localhost:80' },
    payload: { name: 'A project from the interface' }
  })
  assert.strictEqual(own.statusCode, 201)
})

test('a reading request from anywhere is left alone', async (t) => {
  const { app, login } = await setup(t)
  const cookie = sessionCookie(await login())

  // Nothing changes, so nothing is worth forging; and a script with a bearer
  // token sends no origin at all.
  const read = await app.inject({
    url: '/api/projects',
    cookies: { [SESSION_COOKIE]: cookie.value },
    headers: { origin: 'https://not-projense.example' }
  })

  assert.strictEqual(read.statusCode, 200)
})

test('a caller with no origin is left alone', async (t) => {
  const { app, login } = await setup(t)
  const token = sessionCookie(await login()).value

  // A script is not a browser: it has no origin and needs none, because
  // nothing is sending it a cookie.
  const created = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    payload: { name: 'A project from a script' }
  })

  assert.strictEqual(created.statusCode, 201)
})
