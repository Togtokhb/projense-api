import { test } from 'node:test'
import * as assert from 'node:assert'
import Fastify from 'fastify'
import { trustProxyFrom } from '../../src/shared/trust-proxy'

async function addressSeenBy (trustProxy: string | false, remoteAddress: string, forwarded: string) {
  const app = Fastify({ trustProxy })
  app.get('/ip', async (request) => ({ ip: request.ip }))

  try {
    const response = await app.inject({
      url: '/ip',
      remoteAddress,
      headers: { 'x-forwarded-for': forwarded }
    })
    return response.json().ip
  } finally {
    await app.close()
  }
}

test('nothing is believed when no proxy is configured', async () => {
  assert.strictEqual(await addressSeenBy(false, '10.0.0.5', '203.0.113.7'), '10.0.0.5')
})

test('a trusted proxy reports the client, and a forged leading entry is ignored', async () => {
  assert.strictEqual(await addressSeenBy('10.0.0.0/16', '10.0.0.5', '6.6.6.6, 203.0.113.7'), '203.0.113.7')
})

test('a caller outside the list cannot choose its own address', async () => {
  assert.strictEqual(await addressSeenBy('10.0.0.0/16', '198.51.100.9', '203.0.113.7'), '198.51.100.9')
})

test('an unusable list is refused at boot rather than silently ignored', () => {
  for (const value of ['true', 'loopback-ish', '10.0.0.0/0', '10.0.0.0/33']) {
    assert.throws(() => Fastify({ trustProxy: trustProxyFrom(value) }), Error, value)
  }

  for (const value of ['1', '2', '10.0.0.0/16, 1']) {
    assert.throws(() => trustProxyFrom(value), /hop count/, value)
  }
})

test('an empty value trusts nothing, and a list passes through', () => {
  assert.strictEqual(trustProxyFrom(undefined), false)
  assert.strictEqual(trustProxyFrom(''), false)
  assert.strictEqual(trustProxyFrom('  '), false)
  assert.strictEqual(trustProxyFrom('10.0.0.0/16'), '10.0.0.0/16')
})
