import { test } from 'node:test'
import * as assert from 'node:assert'
import Fastify from 'fastify'
import { Writable } from 'node:stream'
import { requestSerializer } from '../../src/shared/log-redaction'
import { options } from '../../src/app'

/**
 * The serializer is configured where the server is built, not in a plugin: the
 * logger exists before any plugin runs. This proves the wiring, not just the
 * function — that pino reaches the Fastify request, and that `params` are
 * already filled in by the time the incoming request is logged.
 */
test('a token never reaches the log of a running server', async (t) => {
  const lines: string[] = []
  const stream = new Writable({
    write (chunk, _encoding, done) {
      lines.push(String(chunk))
      done()
    }
  })

  const app = Fastify({
    logger: { level: 'info', serializers: { req: requestSerializer }, stream }
  })
  t.after(() => app.close())

  app.get('/reset/:token', async () => ({ ok: true }))
  app.get('/projects/:id', async () => ({ ok: true }))

  await app.inject({ url: '/reset/a-working-credential' })
  await app.inject({ url: '/projects/6aa24ce4d443db95abae5e9f' })

  const logged = lines.join('')

  assert.ok(!logged.includes('a-working-credential'), 'the token was logged')
  assert.ok(logged.includes('/reset/***'), 'the route was lost along with it')
  assert.ok(logged.includes('/projects/6aa24ce4d443db95abae5e9f'), 'the id was masked too')
})

test('the application is built with the serializer in place', () => {
  // The test above builds its own server, so it proves the serializer works
  // but not that this application uses it. Removing the line in `app.ts` would
  // otherwise leave every test passing and every token back in the log.
  assert.strictEqual(
    (options.logger as { serializers?: { req?: unknown } })?.serializers?.req,
    requestSerializer
  )
})
