import { test } from 'node:test'
import * as assert from 'node:assert'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { build, resetDatabase, signIn } from '../helper'
import { buildOrganizationMcpServer, resolveOrganizationScope } from '../../src/mcp/organization-server'
import { buildMcpServer } from '../../src/mcp/server'
import { resolveMcpScope } from '../../src/mcp/scope'
import { weekBounds } from '../../src/shared/time'

const UB = 'Asia/Ulaanbaatar'
const DAY = 86_400_000

async function setup (t: any, startDate?: Date) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })
  const project = await app.models.Project.create({ orgId: admin.organization._id, name: '112 System', startDate })

  const connect = async (server: any) => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test', version: '1.0.0' })
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    t.after(async () => {
      await client.close().catch(() => {})
      await server.close().catch(() => {})
    })
    return client
  }

  const deps = { models: app.models, providers: app.providers, timeZone: UB }
  const organization = async () => connect(buildOrganizationMcpServer(
    await resolveOrganizationScope(app.models, admin.organization._id), deps))
  const projectOnly = async () => connect(buildMcpServer(
    await resolveMcpScope(app.models.Integration, project), deps))

  const period = async (args: Record<string, unknown> = {}) => {
    const client = await organization()
    const result = await client.callTool({ name: 'get_report_period', arguments: { projectId: project._id.toHexString(), ...args } })
    return JSON.parse((result.content as any)[0].text)
  }

  return { organization, projectOnly, period }
}

test('by default a report covers last week and plans for this one', async (t) => {
  const thisWeek = weekBounds(new Date(), UB)
  const lastWeek = weekBounds(new Date(thisWeek.start.getTime() - DAY / 2), UB)
  // A Wednesday in the week before last, so last week is the project's second.
  const started = new Date(`${weekBounds(new Date(lastWeek.start.getTime() - DAY / 2), UB).firstDay}T00:00:00Z`)
  const { period } = await setup(t, new Date(started.getTime() + 2 * DAY))

  assert.deepStrictEqual(await period(), {
    reporting: { from: lastWeek.firstDay, to: lastWeek.lastDay },
    plan: { from: thisWeek.firstDay, to: thisWeek.lastDay },
    projectWeek: 2,
    complete: true
  })
})

test('the week in progress is named as such, so its part-week figures are not read as a whole', async (t) => {
  const thisWeek = weekBounds(new Date(), UB)
  const { period } = await setup(t, new Date(thisWeek.start.getTime() - 30 * DAY))

  const current = await period({ weeksAgo: 0 })

  assert.deepStrictEqual(current.reporting, { from: thisWeek.firstDay, to: thisWeek.lastDay })
  assert.strictEqual(current.complete, false)

  // Counting back is what spares the model the arithmetic: two weeks ago is
  // two Mondays back, whatever the month did in between.
  const older = await period({ weeksAgo: 2 })
  const expected = weekBounds(new Date(thisWeek.start.getTime() - 8 * DAY), UB)
  assert.deepStrictEqual(older.reporting, { from: expected.firstDay, to: expected.lastDay })
})

test('weekOf names the reporting week, and the week a project starts in is its first', async (t) => {
  // Wednesday 1 July: its week began on Monday 29 June.
  const { period } = await setup(t, new Date('2026-07-01T00:00:00Z'))

  assert.deepStrictEqual(await period({ weekOf: '2026-09-09' }), {
    reporting: { from: '2026-09-07', to: '2026-09-13' },
    plan: { from: '2026-09-14', to: '2026-09-20' },
    projectWeek: 11,
    complete: true
  })

  // A named date answers the question; counting back only asks it.
  assert.deepStrictEqual(
    (await period({ weekOf: '2026-09-09', weeksAgo: 5 })).reporting,
    { from: '2026-09-07', to: '2026-09-13' }
  )
  assert.strictEqual((await period({ weekOf: '2026-07-05' })).projectWeek, 1)
})

test('there is no week number without a start, or before it', async (t) => {
  const undated = await setup(t)
  assert.strictEqual((await undated.period({ weekOf: '2026-09-09' })).projectWeek, null)

  const later = await setup(t, new Date('2026-10-01T00:00:00Z'))
  assert.strictEqual((await later.period({ weekOf: '2026-09-09' })).projectWeek, null)
})

test('only the organization server offers it, and it says itself when to use it', async (t) => {
  const { organization, projectOnly } = await setup(t)

  const org = await organization()
  const own = await projectOnly()

  const offered = (await org.listTools()).tools.find((tool: any) => tool.name === 'get_report_period')
  assert.ok(offered)
  assert.ok(!(await own.listTools()).tools.some((tool: any) => tool.name === 'get_report_period'))

  // When to reach for it is in the tool's own description, where the client
  // reads it beside the arguments. The instructions name no tool at all.
  assert.match(offered.description ?? '', /pass the dates it returns to the other tools/)
  assert.doesNotMatch(org.getInstructions() ?? '', /get_report_period/)
})
