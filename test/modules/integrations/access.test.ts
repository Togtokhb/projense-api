import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, resetDatabase, signIn } from '../../helper'
import { startStubProvider } from '../../providers/allcall-pms/stub-server'

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const stub = await startStubProvider({ username: '95104585', password: 'super-secret-password' })
  t.after(() => stub.close())

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: '112 System' }
  })
  const projectId = JSON.parse(project.payload).id

  const created = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: '112 Task API',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'super-secret-password' }
    }
  })

  return { app, admin, projectId, stub, created }
}

test('credentials never appear in any response', async (t) => {
  const { app, admin, created } = await setup(t)

  assert.strictEqual(created.statusCode, 201)
  const body = JSON.parse(created.payload)
  assert.strictEqual(body.credentialHint, '9510****')

  for (const payload of [created.payload,
    (await app.inject({ url: '/api/integrations', headers: admin.headers })).payload,
    (await app.inject({ url: `/api/integrations/${body.id}`, headers: admin.headers })).payload]) {
    assert.ok(!payload.includes('super-secret-password'))
    assert.ok(!payload.includes('95104585'))
    assert.ok(!payload.includes('ciphertext'))
  }
})

test('credentials are stored encrypted, not in the clear', async (t) => {
  const { app, created } = await setup(t)
  const { id } = JSON.parse(created.payload)

  const stored = await app.models.Integration.findById(id).select('+credentials')
  const raw = JSON.stringify(stored?.credentials)

  assert.ok(!raw.includes('super-secret-password'))
  assert.ok(!raw.includes('95104585'))
  assert.ok(stored?.credentials.authTag)
})

test('only an admin may create an integration or test it', async (t) => {
  const { app, projectId, stub, created } = await setup(t)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })
  const { id } = JSON.parse(created.payload)

  const create = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: manager.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: 'Second',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'super-secret-password' }
    }
  })
  assert.strictEqual(create.statusCode, 403)

  const test = await app.inject({ url: `/api/integrations/${id}/test`, method: 'POST', headers: manager.headers })
  assert.strictEqual(test.statusCode, 403)
})

test('a manager may run a sync but a viewer may not', async (t) => {
  const { app, created } = await setup(t)
  const { id } = JSON.parse(created.payload)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })
  const viewer = await signIn(app, { org: 'Alpha', role: 'viewer' })

  const allowed = await app.inject({ url: `/api/integrations/${id}/sync`, method: 'POST', headers: manager.headers })
  assert.strictEqual(allowed.statusCode, 200)

  const denied = await app.inject({ url: `/api/integrations/${id}/sync`, method: 'POST', headers: viewer.headers })
  assert.strictEqual(denied.statusCode, 403)
})

test('another organization cannot see, sync or inspect the integration', async (t) => {
  const { app, created } = await setup(t)
  const { id } = JSON.parse(created.payload)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  assert.strictEqual(JSON.parse((await app.inject({ url: '/api/integrations', headers: outsider.headers })).payload).total, 0)
  assert.strictEqual((await app.inject({ url: `/api/integrations/${id}`, headers: outsider.headers })).statusCode, 404)
  assert.strictEqual((await app.inject({ url: `/api/integrations/${id}/sync`, method: 'POST', headers: outsider.headers })).statusCode, 404)
  assert.strictEqual((await app.inject({ url: `/api/integrations/${id}/sync-runs`, headers: outsider.headers })).statusCode, 404)
})

test('rejects a project from another organization and a non-http baseUrl', async (t) => {
  const { app, admin, stub } = await setup(t)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  const foreignProject = await app.inject({
    url: '/api/projects', method: 'POST', headers: outsider.headers, payload: { name: 'Beta project' }
  })

  const crossTenant = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(foreignProject.payload).id,
      provider: 'allcall_pms',
      name: 'Cross',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'super-secret-password' }
    }
  })
  assert.strictEqual(crossTenant.statusCode, 400)

  const badScheme = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse((await app.inject({
        url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Another' }
      })).payload).id,
      provider: 'allcall_pms',
      name: 'Bad',
      config: { baseUrl: 'file:///etc/passwd' },
      credentials: { username: '95104585', password: 'super-secret-password' }
    }
  })
  assert.strictEqual(badScheme.statusCode, 400)
})

test('a connection says what kind of system it is', async (t) => {
  const { app, admin, created } = await setup(t)
  const { id, role } = JSON.parse(created.payload)

  assert.strictEqual(role, 'tasks')
  const listed = JSON.parse((await app.inject({ url: '/api/integrations', headers: admin.headers })).payload)
  assert.strictEqual(listed.items[0].role, 'tasks')
  const stored = await app.models.Integration.findById(id)
  assert.strictEqual(stored?.role, 'tasks')
})

test('a second task system cannot be connected to one project', async (t) => {
  const { app, admin, projectId, stub } = await setup(t)

  const duplicate = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: 'Duplicate',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'super-secret-password' }
    }
  })

  assert.strictEqual(duplicate.statusCode, 409)
  assert.strictEqual(JSON.parse(duplicate.payload).message, 'A task system is already connected to the project')
})

test('the limit is one per kind of system, whichever provider it is', async (t) => {
  const { app, projectId, created } = await setup(t)
  const { orgId } = (await app.models.Integration.findById(JSON.parse(created.payload).id))!

  // Only one provider is registered, so a second task system can only be
  // written past the API — which is the point: the database itself refuses it.
  await assert.rejects(
    app.models.Integration.collection.insertOne({
      orgId, projectId: new Types.ObjectId(projectId), provider: 'jira', role: 'tasks'
    }),
    (err: { code?: number }) => err.code === 11000
  )
})

test('the kind of system is the provider\'s to say, not the request\'s', async (t) => {
  const { app, admin, stub } = await setup(t)
  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Another' }
  })

  const res = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(project.payload).id,
      provider: 'allcall_pms',
      role: 'code',
      name: 'Claimed',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'super-secret-password' }
    }
  })

  // Fastify strips fields the body schema does not name, so the claim is
  // dropped rather than refused; what matters is that it changes nothing.
  assert.strictEqual(res.statusCode, 201)
  assert.strictEqual(JSON.parse(res.payload).role, 'tasks')
})

test('creating with credentials the provider rejects fails and stores nothing', async (t) => {
  const { app, admin, stub } = await setup(t)

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Second project' }
  })

  const res = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(project.payload).id,
      provider: 'allcall_pms',
      name: 'Wrong credentials',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'wrong-password' }
    }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /Could not connect/)
  // The connection from setup() is the only one that exists.
  assert.strictEqual(await app.models.Integration.countDocuments(), 1)
})

test('new credentials clear an error but do not reopen a closed connection', async (t) => {
  const { app, admin, created } = await setup(t)
  const { id } = JSON.parse(created.payload)
  const credentials = { username: '95104585', password: 'super-secret-password' }
  const patch = (payload: object) => app.inject({
    url: `/api/integrations/${id}`, method: 'PATCH', headers: admin.headers, payload
  })

  await app.models.Integration.updateOne({ _id: id }, { status: 'error' })
  assert.strictEqual((await patch({ credentials })).json().status, 'connected')

  await patch({ status: 'disabled' })
  assert.strictEqual((await patch({ credentials })).json().status, 'disabled')

  // Reopening stays a choice somebody makes, and can be made in the same edit.
  assert.strictEqual((await patch({ credentials, status: 'connected' })).json().status, 'connected')
})

test('rotating credentials proves them and discards the cached token', async (t) => {
  const { app, admin, created, stub } = await setup(t)
  const { id } = JSON.parse(created.payload)

  await app.inject({ url: `/api/integrations/${id}/sync`, method: 'POST', headers: admin.headers })
  const cached = await app.models.Integration.findById(id).select('+tokenCache')
  assert.ok(cached?.tokenCache?.ciphertext)

  const rejected = await app.inject({
    url: `/api/integrations/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { credentials: { username: '95104585', password: 'not-the-password' } }
  })
  assert.strictEqual(rejected.statusCode, 400)

  const accepted = await app.inject({
    url: `/api/integrations/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { name: 'Renamed', credentials: { username: '95104585', password: 'super-secret-password' } }
  })
  assert.strictEqual(accepted.statusCode, 200)
  const body = JSON.parse(accepted.payload)
  assert.strictEqual(body.name, 'Renamed')
  assert.strictEqual(body.credentialHint, '9510****')
  assert.ok(!accepted.payload.includes('secret'))

  // The token from the previous credentials is replaced by the one issued
  // while proving the new credentials.
  const updated = await app.models.Integration.findById(id).select('+tokenCache')
  assert.ok(updated?.tokenCache?.ciphertext)
  assert.notStrictEqual(updated?.tokenCache?.ciphertext, cached?.tokenCache?.ciphertext)
  assert.strictEqual(stub.baseUrl.length > 0, true)
})

test('a configuration change without credentials is rejected', async (t) => {
  const { app, admin, created, stub } = await setup(t)
  const { id } = JSON.parse(created.payload)

  const res = await app.inject({
    url: `/api/integrations/${id}`,
    method: 'PATCH',
    headers: admin.headers,
    payload: { config: { baseUrl: stub.baseUrl } }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /Credentials must be supplied/)
})

test('disconnecting removes the connection and its buffered payloads but keeps history', async (t) => {
  const { app, admin, created } = await setup(t)
  const { id } = JSON.parse(created.payload)

  await app.inject({ url: `/api/integrations/${id}/sync`, method: 'POST', headers: admin.headers })
  assert.ok(await app.models.RawEvent.countDocuments({ integrationId: id }) > 0)

  const res = await app.inject({ url: `/api/integrations/${id}`, method: 'DELETE', headers: admin.headers })

  assert.strictEqual(res.statusCode, 200)
  assert.strictEqual(JSON.parse(res.payload).deleted, true)
  assert.ok(JSON.parse(res.payload).rawEventsRemoved > 0)

  assert.strictEqual(await app.models.Integration.countDocuments(), 0)
  assert.strictEqual(await app.models.RawEvent.countDocuments({ integrationId: id }), 0)
  // The record of what ran is deliberately preserved.
  assert.ok(await app.models.SyncRun.countDocuments({ integrationId: id }) > 0)
})

test('only an admin may update or disconnect', async (t) => {
  const { app, created } = await setup(t)
  const { id } = JSON.parse(created.payload)
  const manager = await signIn(app, { org: 'Alpha', role: 'manager' })

  const patch = await app.inject({
    url: `/api/integrations/${id}`, method: 'PATCH', headers: manager.headers, payload: { name: 'Nope' }
  })
  assert.strictEqual(patch.statusCode, 403)

  const remove = await app.inject({ url: `/api/integrations/${id}`, method: 'DELETE', headers: manager.headers })
  assert.strictEqual(remove.statusCode, 403)
})

test('another organization cannot update or disconnect', async (t) => {
  const { app, created } = await setup(t)
  const { id } = JSON.parse(created.payload)
  const outsider = await signIn(app, { org: 'Beta', role: 'admin' })

  const patch = await app.inject({
    url: `/api/integrations/${id}`, method: 'PATCH', headers: outsider.headers, payload: { name: 'Nope' }
  })
  assert.strictEqual(patch.statusCode, 404)

  const remove = await app.inject({ url: `/api/integrations/${id}`, method: 'DELETE', headers: outsider.headers })
  assert.strictEqual(remove.statusCode, 404)
  assert.strictEqual(await app.models.Integration.countDocuments(), 1)
})

test('an internal address is refused unless an operator permits it', async (t) => {
  // A deployment that has not been told to reach internal networks.
  const app = await build(t, { OUTBOUND_ALLOWED_HOSTS: '' })
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Probe target' }
  })
  const projectId = JSON.parse(project.payload).id

  const attempt = (baseUrl: string) => app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: 'Probe',
      config: { baseUrl },
      credentials: { username: 'tester', password: 'secret' }
    }
  })

  // An administrator is an ordinary customer, not an operator, and this form
  // decides where the deployment makes requests — so what it accepts is the
  // operator's decision, not theirs.
  for (const baseUrl of [
    'http://127.0.0.1:27017/x',
    'http://10.0.3.14:8080/api',
    'http://192.168.1.5/api'
  ]) {
    const res = await attempt(baseUrl)
    assert.strictEqual(res.statusCode, 400, baseUrl)
    assert.match(JSON.parse(res.payload).message, /internal network/)
  }

  // The metadata service returns the credentials of the whole deployment, so
  // it is refused whatever the operator has permitted.
  const metadata = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: 'Metadata',
      config: { baseUrl: 'http://169.254.169.254/latest/meta-data/' },
      credentials: { username: 'tester', password: 'secret' }
    }
  })
  assert.strictEqual(metadata.statusCode, 400)
  assert.match(JSON.parse(metadata.payload).message, /not permitted/)

  assert.strictEqual(await app.models.Integration.countDocuments(), 0)
})

test('the metadata service stays blocked even when it is on the allow list', async (t) => {
  const app = await build(t, { OUTBOUND_ALLOWED_HOSTS: '169.254.169.254,127.0.0.1' })
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Probe target' }
  })

  const res = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(project.payload).id,
      provider: 'allcall_pms',
      name: 'Metadata',
      config: { baseUrl: 'http://169.254.169.254/' },
      credentials: { username: 'tester', password: 'secret' }
    }
  })

  assert.strictEqual(res.statusCode, 400)
  assert.match(JSON.parse(res.payload).message, /not permitted/)
})

test('a failed connection check does not describe what went wrong upstream', async (t) => {
  const { app, admin } = await setup(t)

  const project = await app.inject({
    url: '/api/projects', method: 'POST', headers: admin.headers, payload: { name: 'Nothing listening' }
  })

  const res = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId: JSON.parse(project.payload).id,
      provider: 'allcall_pms',
      name: 'Closed port',
      config: { baseUrl: 'http://127.0.0.1:1/api' },
      credentials: { username: 'tester', password: 'secret' }
    }
  })

  assert.strictEqual(res.statusCode, 400)
  const { message } = JSON.parse(res.payload)

  // Telling a refused connection from a wrong password from an unknown path is
  // enough to map a network from outside, so the caller gets one message and
  // the detail goes to the log.
  assert.strictEqual(message, 'Could not connect to the provider. Check the address and the credentials')
  assert.ok(!message.includes('ECONNREFUSED'))
  assert.ok(!message.includes('127.0.0.1'))
})

test('a named provider error is no more welcome on the way in', async (t) => {
  const { app, admin, projectId, stub } = await setup(t)

  const res = await app.inject({
    url: '/api/integrations',
    method: 'POST',
    headers: admin.headers,
    payload: {
      projectId,
      provider: 'allcall_pms',
      name: 'Wrong password',
      config: { baseUrl: stub.baseUrl },
      credentials: { username: '95104585', password: 'not-the-password' }
    }
  })

  assert.strictEqual(res.statusCode, 400)
  const { message } = JSON.parse(res.payload)

  // The provider now names its refusal, which is worth having on a connection
  // somebody already owns. On the way in it would say which half of the
  // credentials was wrong, so the one message stands.
  assert.strictEqual(message, 'Could not connect to the provider. Check the address and the credentials')
  assert.ok(!message.includes('INVALID_CREDENTIALS'))
  assert.ok(!message.toLowerCase().includes('password'))
})
