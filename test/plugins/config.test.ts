import { test } from 'node:test'
import * as assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configSchema } from '../../src/plugins/config'

const ROOT = join(__dirname, '..', '..')

/** The settings named in an env file, ignoring comments and blank lines. */
function keysOf (file: string): string[] {
  return readFileSync(join(ROOT, file), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && line.includes('='))
    .map((line) => line.split('=')[0])
}

/**
 * A setting with a default does not stop the application from starting when it
 * is missing — it changes behaviour quietly instead. `SCHEDULER_ENABLED` was
 * absent from `.env` for a while and the scheduler simply ran, which is the
 * failure these tests are here to catch.
 */
test('every setting the application reads is documented in .env.example', async () => {
  const documented = new Set(keysOf('.env.example'))
  const missing = Object.keys(configSchema.properties).filter((key) => !documented.has(key))

  assert.deepStrictEqual(missing, [], `add to .env.example: ${missing.join(', ')}`)
})

test('.env.example names nothing the application does not read', async () => {
  const known = new Set(Object.keys(configSchema.properties))
  const unknown = keysOf('.env.example').filter((key) => !known.has(key))

  // A leftover line is worse than no line: it suggests a setting that does
  // nothing.
  assert.deepStrictEqual(
    unknown,
    [],
    `remove from .env.example, or add to the schema: ${unknown.join(', ')}`
  )
})

test('a setting is either required or has a default, never neither', async () => {
  const required = new Set(configSchema.required as readonly string[])

  for (const [key, definition] of Object.entries(configSchema.properties)) {
    if (!('default' in (definition as object)) && !required.has(key)) {
      // Neither required nor defaulted means the code has to cope with it being
      // absent — a decision worth making on purpose rather than by omission.
      assert.fail(`${key} has no default and is not required`)
    }
  }

  // The secrets and the database are what the service genuinely cannot run
  // without; everything else has a working default.
  assert.deepStrictEqual([...required].sort(), ['CREDENTIAL_KEY', 'JWT_SECRET', 'MONGODB_URI'])
})

test('the API reference is off unless a deployment asks for it', async () => {
  const properties = configSchema.properties as Record<string, { default?: unknown }>

  // Nothing outside the interface calls this API, so a deployment has no
  // reason to publish a map of itself. A developer turns it on locally.
  assert.strictEqual(properties.DOCS_ENABLED.default, false)
})

test('no proxy is trusted unless one is named', () => {
  const properties = configSchema.properties as Record<string, { default?: unknown }>

  // Believing X-Forwarded-For from anyone lets a caller pick the address the
  // rate limit and the audit log see.
  assert.strictEqual(properties.TRUST_PROXY.default, '')
})
