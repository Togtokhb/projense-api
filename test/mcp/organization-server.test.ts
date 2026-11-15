import { test } from 'node:test'
import * as assert from 'node:assert'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { build, resetDatabase, signIn } from '../helper'
import { buildOrganizationMcpServer, resolveOrganizationScope } from '../../src/mcp/organization-server'

const CREDENTIALS = { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' }

async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const orgId = admin.organization._id

  const connected = await app.models.Project.create({ orgId, name: '112 System' })
  const plain = await app.models.Project.create({ orgId, name: 'Website' })
  await app.models.Project.create({ orgId, name: 'Old portal', archived: true, archivedAt: new Date() })

  await app.models.Integration.create({
    orgId,
    projectId: connected._id,
    provider: 'allcall_pms',
    role: 'tasks',
    name: 'PMS',
    config: {},
    credentials: CREDENTIALS,
    credentialHint: 'x'
  })

  const connect = async (organization = orgId) => {
    const server = buildOrganizationMcpServer(
      await resolveOrganizationScope(app.models, organization),
      { models: app.models, providers: app.providers, timeZone: 'Asia/Ulaanbaatar' }
    )
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    t.after(async () => {
      await client.close().catch(() => {})
      await server.close().catch(() => {})
    })
    return client
  }

  const call = async (client: any, name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args })
    const text = result.content[0].text
    return { isError: result.isError === true, text, json: () => JSON.parse(text) }
  }

  return { app, admin, orgId, connected, plain, connect, call }
}

test('every tool but list_projects asks for a project, and none for an organization', async (t) => {
  const { connect } = await setup(t)
  const client = await connect()

  const { tools } = await client.listTools()

  assert.deepStrictEqual(tools.map((tool: any) => tool.name).sort(), [
    'compare_periods',
    'get_metric_series',
    'get_project_overview',
    'get_report_period',
    'list_actions',
    'list_insights',
    'list_pending_approvals',
    'list_projects',
    'list_stages',
    'list_tasks'
  ])

  for (const tool of tools) {
    const properties = Object.keys((tool.inputSchema as any).properties ?? {})
    assert.ok(!properties.includes('orgId'), `${tool.name} exposes orgId`)
    assert.ok(!properties.includes('integrationId'), `${tool.name} exposes integrationId`)
    assert.strictEqual(properties.includes('projectId'), tool.name !== 'list_projects', tool.name)
    assert.strictEqual(tool.annotations?.readOnlyHint, true, `${tool.name} is not marked read-only`)
  }
})

test('the server tells a client what it is and how to write its numbers', async (t) => {
  const { connect } = await setup(t)
  const client = await connect()

  const instructions = client.getInstructions() ?? ''

  // What no single tool can say: what this server is for, and how its figures
  // are to be written. Which tool to call and when is said by the tools, each
  // in its own description, and is not repeated here.
  assert.match(instructions, /Projense measures/)
  assert.match(instructions, /never "0\.26"/)
})

test('a provider\'s tools are offered only to an organization connected to it', async (t) => {
  const { app, connect } = await setup(t)
  const other = await signIn(app, { org: 'Beta', role: 'admin' })
  await app.models.Project.create({ orgId: other.organization._id, name: 'Beta work' })

  const client = await connect(other.organization._id)
  const { tools } = await client.listTools()

  // `list_tasks` is not among them: work by name is a question every tracker
  // answers, so the core answers it for any organization.
  for (const name of ['list_pending_approvals', 'list_stages', 'list_actions']) {
    assert.ok(!tools.some((tool: any) => tool.name === name), name)
  }
  assert.ok(tools.some((tool: any) => tool.name === 'list_tasks'))
})

test('list_projects lists the organization\'s own tracked projects', async (t) => {
  const { app, connect, call, connected } = await setup(t)
  const other = await signIn(app, { org: 'Beta', role: 'admin' })
  await app.models.Project.create({ orgId: other.organization._id, name: 'Beta Secret' })

  const client = await connect()
  const projects = (await call(client, 'list_projects')).json()

  assert.deepStrictEqual(projects.map((project: any) => project.name), ['112 System', 'Website'])
  const first = projects[0]
  assert.strictEqual(first.projectId, connected._id.toHexString())
  assert.deepStrictEqual(first.connectedTo, ['allcall_pms'])
  // The same name the overview uses. One field under two names across two
  // tools would be worse than the word it was renamed away from.
  assert.strictEqual(first.state, 'planning')
  assert.strictEqual(first.status, undefined)

  const all = (await call(client, 'list_projects', { includeArchived: true })).json()
  assert.deepStrictEqual(all.map((project: any) => project.name), ['112 System', 'Old portal', 'Website'])
})

test('a project tool answers for the project it is given', async (t) => {
  const { connect, call, plain } = await setup(t)
  const client = await connect()

  const overview = await call(client, 'get_project_overview', { projectId: plain._id.toHexString() })

  assert.strictEqual(overview.isError, false)
  assert.strictEqual(overview.json().name, 'Website')
  assert.strictEqual(overview.json().archived, false)
  assert.strictEqual(overview.json().archivedAt, null)
})

test('an archived project still answers, and says that it is archived', async (t) => {
  const { app, orgId, connect, call } = await setup(t)
  const archivedAt = new Date('2026-09-30T08:00:00Z')
  const old = await app.models.Project.findOne({ orgId, name: 'Old portal' })
  await app.models.Project.updateOne({ _id: old._id }, { archivedAt })
  const client = await connect()

  const overview = await call(client, 'get_project_overview', { projectId: old._id.toHexString() })

  assert.strictEqual(overview.isError, false)
  assert.strictEqual(overview.json().archived, true)
  assert.strictEqual(overview.json().archivedAt, archivedAt.toISOString())
})

test('another organization\'s project reads exactly like one that does not exist', async (t) => {
  const { app, connect, call } = await setup(t)
  const other = await signIn(app, { org: 'Beta', role: 'admin' })
  const foreign = await app.models.Project.create({ orgId: other.organization._id, name: 'Beta Secret' })

  const client = await connect()
  const reached = await call(client, 'get_project_overview', { projectId: foreign._id.toHexString() })
  const missing = await call(client, 'get_project_overview', { projectId: '0123456789abcdef01234567' })

  assert.strictEqual(reached.isError, true)
  assert.doesNotMatch(reached.text, /Beta Secret/)
  assert.strictEqual(reached.text, missing.text)
})

test('a projectId that is not an id is refused before anything is read', async (t) => {
  const { connect, call } = await setup(t)
  const client = await connect()

  const result = await call(client, 'get_project_overview', { projectId: '{"$ne":null}' })

  assert.strictEqual(result.isError, true)
  // Not "no such tool": the refusal has to come from the projectId being read,
  // which is what this is here to prove.
  assert.doesNotMatch(result.text, /not found/)
})

test('a provider tool says so when the project is not connected to it', async (t) => {
  const { connect, call, plain } = await setup(t)
  const client = await connect()

  const result = await call(client, 'list_pending_approvals', { projectId: plain._id.toHexString() })

  assert.strictEqual(result.isError, true)
  assert.match(result.text, /not connected to/)
})

test('a provider tool reads the connection of the project it is given', async (t) => {
  const { connect, call, connected } = await setup(t)
  const client = await connect()

  const result = await call(client, 'list_pending_approvals', { projectId: connected._id.toHexString() })

  assert.strictEqual(result.isError, false)
  assert.deepStrictEqual(result.json().items, [])
})
