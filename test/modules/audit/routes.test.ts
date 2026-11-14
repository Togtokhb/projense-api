import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: admin.headers, payload: { name: 'Нэг' }
  })
  const projectId = JSON.parse(created.payload).id

  await app.inject({
    method: 'PATCH',
    url: `/api/projects/${projectId}`,
    headers: admin.headers,
    payload: { status: 'active' }
  })
  await app.auditSettled()

  return { app, admin, projectId }
}

test('an administrator sees what has been done, newest first', async (t) => {
  const { app, admin } = await setup(t)

  const read = await app.inject({ url: '/api/audit', headers: admin.headers })

  assert.strictEqual(read.statusCode, 200)
  const body = read.json()
  assert.deepStrictEqual(
    body.items.map((item: any) => item.action),
    ['project.updated', 'project.created']
  )
  // Copied onto the entry, not looked up when it is read: the account may be
  // gone by then, and a row that resolves to nothing names nobody.
  assert.strictEqual(body.items[0].actor.email, admin.user.email)
  assert.strictEqual(body.items[0].actor.role, 'admin')
  assert.strictEqual(body.items[0].statusCode, 200)
})

test('a manager is refused', async (t) => {
  const { app } = await setup(t)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  const refused = await app.inject({ url: '/api/audit', headers: manager.headers })

  // The log says who tried to sign in and failed, among other things. Reading
  // it is an administrator's business.
  assert.strictEqual(refused.statusCode, 403)
})

test('one organization cannot read another one\'s log', async (t) => {
  const { app } = await setup(t)
  const other = await signIn(app, { org: 'Beta', role: 'admin' })

  const read = await app.inject({ url: '/api/audit', headers: other.headers })

  assert.deepStrictEqual(read.json().items, [])
  assert.strictEqual(read.json().total, 0)
})

test('the trail of one record can be asked for on its own', async (t) => {
  const { app, admin, projectId } = await setup(t)

  const read = await app.inject({
    url: `/api/audit?resourceId=${projectId}`,
    headers: admin.headers
  })

  // Both, newest first. Creation has no id in its path either, and takes one
  // from the reply — so "what happened to this project" reaches back to the
  // moment it was made rather than starting at the first edit.
  assert.deepStrictEqual(
    read.json().items.map((item: any) => item.action),
    ['project.updated', 'project.created']
  )
})

test('total counts the matches, not the page', async (t) => {
  const { app, admin } = await setup(t)

  const page = await app.inject({ url: '/api/audit?limit=1', headers: admin.headers })

  assert.strictEqual(page.json().items.length, 1)
  // Reporting the page length here would read as "there is no more" when there
  // is — a mistake this codebase has made three times.
  assert.strictEqual(page.json().total, 2)

  const next = await app.inject({ url: '/api/audit?limit=1&offset=1', headers: admin.headers })
  assert.strictEqual(next.json().items[0].action, 'project.created')
})

test('an identifier that is not one matches nothing rather than failing', async (t) => {
  const { app, admin } = await setup(t)

  const read = await app.inject({ url: '/api/audit?actorId=not-an-id', headers: admin.headers })

  assert.strictEqual(read.statusCode, 200)
  assert.strictEqual(read.json().total, 0)
})

test('the log cannot be added to or removed through the API', async (t) => {
  const { app, admin } = await setup(t)

  for (const method of ['POST', 'DELETE', 'PATCH'] as const) {
    const attempt = await app.inject({ method, url: '/api/audit', headers: admin.headers })
    assert.strictEqual(attempt.statusCode, 404, `${method} should not be served`)
  }
})

test('the list carries nothing of what changed', async (t) => {
  const { app, admin } = await setup(t)

  const read = await app.inject({ url: '/api/audit', headers: admin.headers })
  const updated = read.json().items.find((item: any) => item.action === 'project.updated')

  // Fifty rows, and a deleted record's last state would be repeated through
  // all of them. What moved is a question for the entry somebody opens.
  assert.strictEqual(updated.change, undefined)
  assert.strictEqual(updated.changedFields, undefined)
})

test('one entry can be opened for what actually changed', async (t) => {
  const { app, admin } = await setup(t)

  const list = await app.inject({ url: '/api/audit', headers: admin.headers })
  const id = list.json().items[0].id

  const entry = await app.inject({ url: `/api/audit/${id}`, headers: admin.headers })

  assert.strictEqual(entry.statusCode, 200)
  assert.deepStrictEqual(entry.json().change, {
    before: { status: 'planning' },
    after: { status: 'active' }
  })
})

test('an entry of another organization is not found', async (t) => {
  const { app, admin } = await setup(t)
  const other = await signIn(app, { org: 'Beta', role: 'admin' })

  const list = await app.inject({ url: '/api/audit', headers: admin.headers })
  const id = list.json().items[0].id

  const refused = await app.inject({ url: `/api/audit/${id}`, headers: other.headers })

  // Not found rather than forbidden: whether an entry exists is itself an
  // answer about another organization.
  assert.strictEqual(refused.statusCode, 404)
})

test('an entry that changed nothing says so plainly', async (t) => {
  const { app, admin } = await setup(t)

  const list = await app.inject({ url: '/api/audit?action=project.created', headers: admin.headers })
  const id = list.json().items[0].id

  const entry = await app.inject({ url: `/api/audit/${id}`, headers: admin.headers })

  // A creation is not a diff. The record it made is there to be read.
  assert.strictEqual(entry.json().change, null)
  assert.deepStrictEqual(entry.json().changedFields, [])
})
