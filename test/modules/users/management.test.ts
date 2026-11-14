import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'
import { CHANNELS } from '../../../src/modules/mail'

async function setup (t: any) {
  const app = await build(t, { RESEND_API_KEY: 're_test_key' })
  await resetDatabase(app)

  const original = CHANNELS.email.send
  CHANNELS.email.send = async () => {}
  t.after(() => { CHANNELS.email.send = original })

  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  /** Somebody already in the organization, without going through an invitation. */
  const member = async (role: string, email: string) =>
    app.models.User.create({
      orgId: admin.organization._id,
      email,
      passwordHash: 'unused-in-token-based-tests',
      name: `${role} user`,
      role
    })

  const as = (user: any) => ({
    authorization: `Bearer ${app.jwt.sign({
      sub: user._id.toHexString(),
      orgId: user.orgId.toHexString(),
      role: user.role
    })}`
  })

  return { app, admin, member, as }
}

test('a manager cannot create or unmake an administrator', async (t) => {
  const { app, member, as } = await setup(t)
  const manager = await member('manager', 'manager@alpha.mn')
  const admin = await member('admin', 'admin@alpha.mn')

  const created = await app.inject({
    url: '/api/users',
    method: 'POST',
    headers: as(manager),
    payload: { name: 'A new admin', email: 'new@alpha.mn', role: 'admin' }
  })

  // A manager may not hand out a role they do not hold, or the boundary
  // between the two is decoration.
  assert.strictEqual(created.statusCode, 403)
  assert.strictEqual(await app.models.User.countDocuments({ email: 'new@alpha.mn' }), 0)

  // Nor take it away. Somebody who could not create the role must not be able
  // to unmake it either.
  const demoted = await app.inject({
    url: `/api/users/${admin._id}`,
    method: 'PATCH',
    headers: as(manager),
    payload: { role: 'viewer' }
  })
  assert.strictEqual(demoted.statusCode, 403)

  const closed = await app.inject({
    url: `/api/users/${admin._id}/disable`,
    method: 'POST',
    headers: as(manager)
  })
  assert.strictEqual(closed.statusCode, 403)
})

test('an administrator may create as many administrators as they like', async (t) => {
  const { app, admin } = await setup(t)

  // There is no role above `admin` to withhold, so administrators administer
  // each other and nobody has to be appointed by somebody higher up.
  for (const email of ['second@alpha.mn', 'third@alpha.mn']) {
    const created = await app.inject({
      url: '/api/users',
      method: 'POST',
      headers: admin.headers,
      payload: { name: 'Another admin', email, role: 'admin' }
    })
    assert.strictEqual(created.statusCode, 201)
    assert.strictEqual(created.json().user.role, 'admin')
  }

  assert.strictEqual(await app.models.User.countDocuments({ role: 'admin' }), 3)
})

test('an organization cannot be left without an administrator', async (t) => {
  const { app, admin, member, as } = await setup(t)
  const second = await member('admin', 'admin2@alpha.mn')

  // No rule counts administrators. The two rules above make it unnecessary:
  // nobody may change their own role or close their own account, and nobody
  // below `admin` may touch one. This checks the outcome rather than the
  // rules, so it still fails if somebody later adds a way to leave an
  // organization or remove a user.
  const demoted = await app.inject({
    url: `/api/users/${second._id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { role: 'viewer' }
  })
  assert.strictEqual(demoted.statusCode, 200)

  // One administrator left, and the paths that could remove them are closed.
  for (const request of [
    { url: `/api/users/${admin.user._id}`, method: 'PATCH' as const, payload: { role: 'viewer' } },
    { url: `/api/users/${admin.user._id}/disable`, method: 'POST' as const, payload: undefined }
  ]) {
    const refused = await app.inject({ ...request, headers: admin.headers })
    assert.strictEqual(refused.statusCode, 403, request.url)
  }

  const bySomebodyBelow = await app.inject({
    url: `/api/users/${admin.user._id}/disable`,
    method: 'POST',
    headers: as(second)
  })
  assert.strictEqual(bySomebodyBelow.statusCode, 403)

  assert.strictEqual(
    await app.models.User.countDocuments({ role: 'admin', status: 'active' }),
    1
  )
})

test('nobody can change their own role or close their own account', async (t) => {
  const { app, admin } = await setup(t)

  const role = await app.inject({
    url: `/api/users/${admin.user._id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { role: 'viewer' }
  })
  assert.strictEqual(role.statusCode, 403)

  const disable = await app.inject({
    url: `/api/users/${admin.user._id}/disable`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(disable.statusCode, 403)

  // A name is nobody else's business.
  const name = await app.inject({
    url: `/api/users/${admin.user._id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { name: 'A better name' }
  })
  assert.strictEqual(name.statusCode, 200)
})

test('closing an account takes effect on the next request', async (t) => {
  const { app, admin, member, as } = await setup(t)
  const manager = await member('manager', 'manager@alpha.mn')

  const before = await app.inject({ url: '/api/users', headers: as(manager) })
  assert.strictEqual(before.statusCode, 200)

  await app.inject({
    url: `/api/users/${manager._id}/disable`,
    method: 'POST',
    headers: admin.headers
  })

  // The token is still perfectly valid; the account behind it is not.
  const after = await app.inject({ url: '/api/users', headers: as(manager) })
  assert.strictEqual(after.statusCode, 401)
})

test('an invited account cannot be switched on instead of accepting', async (t) => {
  const { app, admin } = await setup(t)

  const created = await app.inject({
    url: '/api/users',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' }
  })

  // There is no password to sign in with, so this would create an account
  // that is active and unreachable.
  const enabled = await app.inject({
    url: `/api/users/${created.json().user.id}/enable`,
    method: 'POST',
    headers: admin.headers
  })
  assert.strictEqual(enabled.statusCode, 409)
})

test('a manager may see the list but not add to it', async (t) => {
  const { app, member, as } = await setup(t)
  const manager = await member('manager', 'manager@alpha.mn')

  // A manager picks a project's owner from this list.
  const list = await app.inject({ url: '/api/users', headers: as(manager) })
  assert.strictEqual(list.statusCode, 200)
  assert.ok(list.json().total > 0)

  const invited = await app.inject({
    url: '/api/users',
    method: 'POST',
    headers: as(manager),
    payload: { name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' }
  })
  assert.strictEqual(invited.statusCode, 403)
})

test('one organization cannot reach another\'s people', async (t) => {
  const { app, admin } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin', email: 'admin@beta.mn' })

  const list = await app.inject({ url: '/api/users', headers: outsider.headers })
  assert.strictEqual(list.json().total, 1)

  // Not forbidden but missing: the answer must not confirm that the id exists.
  const reached = await app.inject({
    url: `/api/users/${admin.user._id}`,
    method: 'PATCH',
    headers: outsider.headers,
    payload: { name: 'Renamed by a stranger' }
  })
  assert.strictEqual(reached.statusCode, 404)
})

test('no response carries a password hash or a token', async (t) => {
  const { app, admin } = await setup(t)

  await app.inject({
    url: '/api/users',
    method: 'POST',
    headers: admin.headers,
    payload: { name: 'B. Sarnai', email: 'sarnai@alpha.mn', role: 'viewer' }
  })

  const list = await app.inject({ url: '/api/users', headers: admin.headers })

  for (const secret of ['passwordHash', 'tokenHash', 'invitationToken']) {
    assert.ok(!list.payload.includes(secret), `the list mentions ${secret}`)
  }
})

test('asking for nothing returns everyone, so a name lookup still finds them', async (t) => {
  const { app, admin } = await setup(t)

  for (let n = 0; n < 4; n++) {
    await app.models.User.create({
      orgId: admin.organization._id,
      email: `hun${n}@alpha.mn`,
      name: `Хүн ${n}`,
      role: 'viewer',
      status: 'active'
    })
  }

  const all = await app.inject({ url: '/api/users/', headers: admin.headers })
  const body = JSON.parse(all.payload)

  // The list has two jobs, and the second one — turning an id into a name on
  // a project or a rule — has no page to ask for. A low default would break
  // it silently, so asking for nothing still means everybody.
  assert.strictEqual(body.items.length, body.total)
  assert.ok(body.total >= 5)
  assert.strictEqual(body.limit, 200)

  const paged = await app.inject({ url: '/api/users/?limit=2&offset=1', headers: admin.headers })
  const page = JSON.parse(paged.payload)
  assert.strictEqual(page.items.length, 2)
  assert.strictEqual(page.total, body.total)
  assert.strictEqual(page.offset, 1)
})
