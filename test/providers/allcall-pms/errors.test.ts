import { test } from 'node:test'
import * as assert from 'node:assert'
import { providerError, readErrorCode } from '../../../src/providers/allcall-pms/errors'

/** A stand-in for what `fetch` hands back, down to the one method that is read. */
function body (text: string): Response {
  return { text: async () => text } as Response
}

test('a documented error body gives up its code', async () => {
  const code = await readErrorCode(body(JSON.stringify({
    error: { code: 'INVALID_TOKEN', message: 'Token is invalid or expired' }
  })))

  assert.strictEqual(code, 'INVALID_TOKEN')
})

test('anything else is read as no code at all, never as a failure', async () => {
  // A proxy's error page, an empty body, a shape of its own, a truncated
  // stream: all ordinary ways for a failure to arrive, none of them a reason
  // to lose the status we already know.
  assert.strictEqual(await readErrorCode(body('<html>502 Bad Gateway</html>')), undefined)
  assert.strictEqual(await readErrorCode(body('')), undefined)
  assert.strictEqual(await readErrorCode(body('{"error":"plain string"}')), undefined)
  assert.strictEqual(await readErrorCode(body('{"error":{"code":"')), undefined)
  assert.strictEqual(await readErrorCode(body('{"error":{"code":""}}')), undefined)

  const thrown = { text: async () => { throw new Error('socket closed') } } as unknown as Response
  assert.strictEqual(await readErrorCode(thrown), undefined)
})

test('a body longer than the cap cannot be read as a code', async () => {
  const padded = `{"error":{"code":"INVALID_TOKEN","pad":"${'x'.repeat(8000)}"}}`
  // Cut short, so it no longer parses: an error is not a payload, and reading
  // one without a limit is how a failure becomes a memory problem.
  assert.strictEqual(await readErrorCode(body(padded)), undefined)
})

test('a permanent code outranks a retryable status', () => {
  const permanent = providerError(503, 'AUTH_NOT_CONFIGURED')
  assert.strictEqual(permanent.retryable, false)
  assert.match(permanent.message, /JWT secret/)

  // The same status with nothing to say for itself is still worth waiting on.
  assert.strictEqual(providerError(503, undefined).retryable, true)
  assert.strictEqual(providerError(429, undefined).retryable, true)
  assert.strictEqual(providerError(400, undefined).retryable, false)
})

test('an unknown code is named rather than dressed up', () => {
  const unknown = providerError(500, 'SOMETHING_NEW')

  assert.strictEqual(unknown.message, 'Provider responded with 500 (SOMETHING_NEW)')
  assert.strictEqual(unknown.code, 'SOMETHING_NEW')
  // Unknown says nothing about how long it will last, so the status decides.
  assert.strictEqual(unknown.retryable, true)
})
