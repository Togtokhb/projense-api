import { test } from 'node:test'
import * as assert from 'node:assert'
import { ApiClient } from '../../../src/providers/allcall-pms/client'
import { ProviderError } from '../../../src/providers/types'
import { startStubProvider } from './stub-server'

function adapterFor (baseUrl: string, overrides: Record<string, unknown> = {}) {
  return new ApiClient({
    baseUrl,
    credentials: { username: 'tester', password: 'secret' },
    ...overrides
  })
}

test('logs in and fetches the plan', async (t) => {
  const stub = await startStubProvider()
  t.after(() => stub.close())

  const { tasks } = await adapterFor(stub.baseUrl).fetchPlan()

  assert.strictEqual(tasks.length, 2)
  assert.deepStrictEqual(tasks.map((task) => task.externalKey), ['3', '3.4'])
  assert.strictEqual(tasks[1].externalId, '5')
})

test('asks for actions and returns them with each task', async (t) => {
  const stub = await startStubProvider()
  t.after(() => stub.close())

  const { tasks } = await adapterFor(stub.baseUrl).fetchPlan()

  const withActions = tasks.find((task) => task.externalKey === '3.4')!
  assert.deepStrictEqual(withActions.counts, { actions: 2 })
  const actions = (withActions.raw as unknown as { node: { actions: Record<string, unknown>[] } }).node.actions
  assert.strictEqual(actions[0].workflow_status, 'PENDING')
  assert.strictEqual(actions[1].workflow_status, 'APPROVED')

  // The actions come with the plan. Without them there is no way to tell
  // reported work from accepted work, which is the point of collecting this.
  assert.ok(stub.calls.some((call) => call.path.endsWith('/project-data')))
})

test('collects everything in a single request', async (t) => {
  const stub = await startStubProvider()
  t.after(() => stub.close())

  await adapterFor(stub.baseUrl).fetchPlan()

  const taskRequests = stub.calls.filter((call) => call.path.endsWith('/project-data'))
  assert.strictEqual(taskRequests.length, 1)
})

test('reuses one token across requests', async (t) => {
  const stub = await startStubProvider()
  t.after(() => stub.close())

  const adapter = adapterFor(stub.baseUrl)
  await adapter.fetchPlan()
  await adapter.fetchPlan()
  await adapter.fetchPlan()

  assert.strictEqual(stub.loginCount(), 1)
})

test('logs in again when the cached token is about to expire', async (t) => {
  const stub = await startStubProvider()
  t.after(() => stub.close())

  const adapter = adapterFor(stub.baseUrl, {
    cachedToken: { token: 'stale', expiresAt: new Date(Date.now() + 60_000) }
  })
  await adapter.fetchPlan()

  // Within the five-minute skew, so the stale token is replaced.
  assert.strictEqual(stub.loginCount(), 1)
})

test('recovers from a rejected token by logging in again', async (t) => {
  const stub = await startStubProvider({ expireTokenOnce: true })
  t.after(() => stub.close())

  const { tasks } = await adapterFor(stub.baseUrl).fetchPlan()

  assert.strictEqual(tasks.length, 2)
  assert.strictEqual(stub.loginCount(), 2)
})

test('retries server errors and then succeeds', async (t) => {
  const stub = await startStubProvider({ failTimes: 2 })
  t.after(() => stub.close())

  const { tasks } = await adapterFor(stub.baseUrl).fetchPlan()

  assert.strictEqual(tasks.length, 2)
})

test('gives up after the retry budget is exhausted', async (t) => {
  const stub = await startStubProvider({ failTimes: 10 })
  t.after(() => stub.close())

  await assert.rejects(
    () => adapterFor(stub.baseUrl).fetchPlan(),
    (err: ProviderError) => err.status === 500 && err.retryable
  )
})

test('does not retry invalid credentials', async (t) => {
  const stub = await startStubProvider({ password: 'different' })
  t.after(() => stub.close())

  await assert.rejects(
    () => adapterFor(stub.baseUrl).testConnection(),
    (err: ProviderError) => err.status === 401 && err.retryable === false
  )
})

test('a permanent 503 is asked for once, not three times', async (t) => {
  const stub = await startStubProvider({ authNotConfigured: true })
  t.after(() => stub.close())

  // The status alone says "passing fault, try again"; the code says the other
  // end has a setting nobody filled in, and will say so in two hours too.
  await assert.rejects(
    () => adapterFor(stub.baseUrl).fetchPlan(),
    (err: ProviderError) =>
      err.status === 503 &&
      err.code === 'AUTH_NOT_CONFIGURED' &&
      err.retryable === false &&
      /JWT secret/.test(err.message)
  )

  assert.strictEqual(stub.calls.length, 1)
})

test('a 500 with no code is still retried', async (t) => {
  const stub = await startStubProvider({ failTimes: 10 })
  t.after(() => stub.close())

  await assert.rejects(
    () => adapterFor(stub.baseUrl).fetchPlan(),
    (err: ProviderError) => err.retryable
  )

  // The login request and the two retries the budget allows: it never gets
  // far enough to ask for the plan.
  assert.strictEqual(stub.calls.length, 3)
})

test('the failure is worded from the code, never from the provider', async (t) => {
  const stub = await startStubProvider({ password: 'different' })
  t.after(() => stub.close())

  await assert.rejects(
    () => adapterFor(stub.baseUrl).testConnection(),
    (err: ProviderError) => {
      assert.strictEqual(err.code, 'INVALID_CREDENTIALS')
      // The provider's own sentence is left where it was read.
      assert.doesNotMatch(err.message, /Username or password is wrong/)
      assert.match(err.message, /rejected the username or password/)
      return true
    }
  )
})

test('times out a slow provider', async (t) => {
  const stub = await startStubProvider({ delayMs: 300 })
  t.after(() => stub.close())

  await assert.rejects(() => adapterFor(stub.baseUrl, { timeoutMs: 50, maxRetries: 1 }).fetchPlan())
})

test('ignores addresses inside the response and builds every request from the base', async (t) => {
  const stub = await startStubProvider()
  t.after(() => stub.close())

  await adapterFor(stub.baseUrl).fetchPlan()

  // The stub advertises a download_url on evil.example.com; every call still went
  // to the configured host.
  assert.deepStrictEqual(
    stub.calls.map((call) => call.path),
    ['/Task/api/v1/auth/login', '/Task/api/v1/project-data']
  )
})
