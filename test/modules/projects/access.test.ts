import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, signIn } from '../../helper'

async function projectIn (app: any, headers: Record<string, string>, name: string) {
  const res = await app.inject({ url: '/api/projects', method: 'POST', headers, payload: { name } })
  return JSON.parse(res.payload).id
}

test('a project is invisible to another organization', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const alpha = await signIn(app, { org: 'Alpha' })
  const beta = await signIn(app, { org: 'Beta' })

  const alphaProject = await projectIn(app, alpha.headers, 'Alpha Secret')
  await projectIn(app, beta.headers, 'Beta Project')

  const list = await app.inject({ url: '/api/projects', headers: beta.headers })
  const body = JSON.parse(list.payload)
  assert.strictEqual(body.total, 1)
  assert.strictEqual(body.items[0].name, 'Beta Project')

  // Not 403: the API must not confirm that the id exists at all.
  const direct = await app.inject({ url: `/api/projects/${alphaProject}`, headers: beta.headers })
  assert.strictEqual(direct.statusCode, 404)
})

test('another organization cannot modify or archive a project', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const alpha = await signIn(app, { org: 'Alpha' })
  const beta = await signIn(app, { org: 'Beta' })

  const alphaProject = await projectIn(app, alpha.headers, 'Alpha Secret')

  const patch = await app.inject({
    url: `/api/projects/${alphaProject}`,
    method: 'PATCH',
    headers: beta.headers,
    payload: { name: 'Hijacked' }
  })
  assert.strictEqual(patch.statusCode, 404)

  const remove = await app.inject({
    url: `/api/projects/${alphaProject}`,
    method: 'DELETE',
    headers: beta.headers
  })
  assert.strictEqual(remove.statusCode, 404)

  const untouched = await app.models.Project.findById(alphaProject)
  assert.strictEqual(untouched?.name, 'Alpha Secret')
  assert.strictEqual(untouched?.status, 'planning')
})

test('a viewer can read but not write', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha' })
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const project = await projectIn(app, admin.headers, 'Readable')

  const read = await app.inject({ url: `/api/projects/${project}`, headers: viewer.headers })
  assert.strictEqual(read.statusCode, 200)

  const create = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: viewer.headers,
    payload: { name: 'Not allowed' }
  })
  assert.strictEqual(create.statusCode, 403)

  const patch = await app.inject({
    url: `/api/projects/${project}`,
    method: 'PATCH',
    headers: viewer.headers,
    payload: { name: 'Not allowed' }
  })
  assert.strictEqual(patch.statusCode, 403)

  const remove = await app.inject({ url: `/api/projects/${project}`, method: 'DELETE', headers: viewer.headers })
  assert.strictEqual(remove.statusCode, 403)
})

test('a manager can write, matching the role hierarchy', async (t) => {
  const app = await build(t)
  await resetDatabase(app)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  const res = await app.inject({
    url: '/api/projects',
    method: 'POST',
    headers: manager.headers,
    payload: { name: 'Managed project' }
  })

  assert.strictEqual(res.statusCode, 201)
})

test('projects require authentication', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  assert.strictEqual((await app.inject({ url: '/api/projects' })).statusCode, 401)
  assert.strictEqual(
    (await app.inject({ url: '/api/projects', method: 'POST', payload: { name: 'x' } })).statusCode,
    401
  )
})
