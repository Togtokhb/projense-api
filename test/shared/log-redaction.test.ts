import { test } from 'node:test'
import * as assert from 'node:assert'
import { maskTokensInUrl, requestSerializer } from '../../src/shared/log-redaction'

const asRequest = (url: string, params?: Record<string, unknown>) =>
  ({ url, params, method: 'GET', host: 'localhost', ip: '::1', socket: { remotePort: 1 } } as never)

test('a token in the path is replaced, and the route stays readable', () => {
  const url = maskTokensInUrl(asRequest(
    '/api/auth/reset-password/9HlF6bJaC261ARSBUPoChEfET2tnGQmi56VBIPiKNZM',
    { token: '9HlF6bJaC261ARSBUPoChEfET2tnGQmi56VBIPiKNZM' }
  ))

  // A log that cannot say which endpoint was called is not worth keeping, so
  // the path survives and only the credential in it goes.
  assert.strictEqual(url, '/api/auth/reset-password/***')
})

test('an identifier is left alone', () => {
  const url = maskTokensInUrl(asRequest(
    '/api/projects/6aa24ce4d443db95abae5e9f/metrics',
    { id: '6aa24ce4d443db95abae5e9f' }
  ))

  // An id is what makes a log line useful when something goes wrong, and an id
  // is not a credential.
  assert.strictEqual(url, '/api/projects/6aa24ce4d443db95abae5e9f/metrics')
})

test('a route with both keeps the id and loses the token', () => {
  const url = maskTokensInUrl(asRequest(
    '/api/things/abc/confirm/secret-value',
    { id: 'abc', confirmToken: 'secret-value' }
  ))

  assert.strictEqual(url, '/api/things/abc/confirm/***')
})

test('a request that matched no route is left as it arrived', () => {
  // 404s never reach a route, so there are no params to read. Nothing is
  // guessed from the shape of the path: a heuristic that masks anything long
  // enough would hide ids and still miss short tokens.
  assert.strictEqual(
    maskTokensInUrl(asRequest('/api/alerts/verify/old-path-token')),
    '/api/alerts/verify/old-path-token'
  )
})

test('the serialised request carries what the default one did', () => {
  const logged = requestSerializer(asRequest('/api/health', {}))

  assert.deepStrictEqual(logged, {
    method: 'GET',
    url: '/api/health',
    host: 'localhost',
    remoteAddress: '::1',
    remotePort: 1
  })
})
