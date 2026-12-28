import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase } from '../helper'
import { TAGS } from '../../src/shared/openapi'

/** The generated document, as a caller would fetch it. */
async function spec (app: any) {
  const response = await app.inject({ url: '/api/docs/json' })
  assert.strictEqual(response.statusCode, 200)

  return JSON.parse(response.payload)
}

/** Every documented operation, with the path and method it belongs to. */
function operations (document: any) {
  const found: { path: string; method: string; operation: any }[] = []

  for (const [path, methods] of Object.entries<any>(document.paths)) {
    for (const [method, operation] of Object.entries<any>(methods)) {
      found.push({ path, method, operation })
    }
  }

  return found
}

test('the reference is built from the schemas the routes already declare', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'true' })
  await resetDatabase(app)

  const document = await spec(app)

  assert.strictEqual(document.openapi, '3.1.0')
  assert.strictEqual(document.info.title, 'Projense')

  // Nothing is written twice: the request body below is the same schema the
  // server validates against.
  const setup = document.paths['/api/auth/setup/{token}'].post
  assert.ok(setup.requestBody.content['application/json'].schema.properties.password)
  assert.ok(setup.responses['200'])
})

test('every operation belongs to a group', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'true' })

  const document = await spec(app)
  const known = new Set(TAGS.map((tag) => tag.name))

  const untagged = operations(document)
    .filter(({ operation }) => !operation.tags?.length)
    .map(({ method, path }) => `${method.toUpperCase()} ${path}`)

  // A route added to a new directory has no group until somebody gives it one,
  // and an ungrouped route is one nobody finds.
  assert.deepStrictEqual(untagged, [], 'these operations have no tag')

  for (const { path, method, operation } of operations(document)) {
    for (const tag of operation.tags) {
      assert.ok(known.has(tag), `${method.toUpperCase()} ${path} uses an unknown tag: ${tag}`)
    }
  }
})

test('only the routes that need no token are documented as open', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'true' })

  const document = await spec(app)

  // Declared once for the whole document, so a route added later is protected
  // in the reference until somebody says otherwise.
  assert.deepStrictEqual(document.security, [{ bearerAuth: [] }])

  const open = operations(document)
    .filter(({ operation }) => Array.isArray(operation.security) && operation.security.length === 0)
    .map(({ method, path }) => `${method.toUpperCase()} ${path}`)
    .sort()

  assert.deepStrictEqual(open, [
    'GET /api/',
    'GET /api/auth/invitation/{token}',
    'GET /api/auth/reset-password/{token}',
    'GET /api/auth/setup/{token}',
    'GET /api/health',
    'GET /api/recipients/unsubscribe/{token}',
    'GET /api/recipients/verify/{token}',
    'POST /api/auth/forgot-password',
    'POST /api/auth/invitation/{token}',
    'POST /api/auth/login',
    'POST /api/auth/logout',
    'POST /api/auth/reset-password/{token}',
    'POST /api/auth/setup/{token}'
  ])
})

test('no response is documented as returning a secret', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'true' })

  const document = await spec(app)

  // Credentials are legitimately *sent* — an integration is created with the
  // password it will use — so only what the server promises to send back is
  // checked here.
  const responses = operations(document)
    .map(({ path, method, operation }) => ({
      where: `${method.toUpperCase()} ${path}`,
      text: JSON.stringify(operation.responses ?? {})
    }))

  const secrets = [
    // The session token above all: it is set as an HttpOnly cookie, and a copy
    // in a body would be captured by every proxy that logs one. Listing it
    // here is what keeps that a rule rather than a habit.
    'token',
    'verificationToken',
    'unsubscribeToken',
    'passwordHash',
    'tokenCache',
    'credentials',
    'apiKey'
  ]

  // The one exception: an MCP token has to reach its owner once, and this
  // is that once. Only its hash is stored, and nothing can show it again.
  const shownOnce = new Set(['POST /api/mcp-tokens/ token'])

  // Named after the secret, but only its last characters.
  const hints = ['"tokenHint"']

  for (const { where, text } of responses) {
    const checked = hints.reduce((rest, hint) => rest.replaceAll(hint, ''), text)

    for (const secret of secrets) {
      if (shownOnce.has(`${where} ${secret}`)) continue
      // A reference that promises a field the server will not send is a
      // reference that invites somebody to ask for it.
      assert.ok(!checked.includes(secret), `${where} is documented as returning ${secret}`)
    }
  }

  // The masked hints are what a caller does get, and they are documented.
  assert.ok(JSON.stringify(document).includes('credentialHint'))
})

test('a deployment can turn the reference off', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'false' })

  // Nothing outside the interface calls this API, so a deployment has no
  // reason to publish a map of itself.
  for (const url of ['/api/docs', '/api/docs/json']) {
    assert.strictEqual((await app.inject({ url })).statusCode, 404)
  }

  // The API itself is unaffected.
  assert.strictEqual((await app.inject({ url: '/api/health' })).statusCode, 200)
})

test('the browsable page is served', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'true' })

  const response = await app.inject({ url: '/api/docs' })

  // Fastify redirects to the trailing slash before serving the page.
  assert.ok([200, 302].includes(response.statusCode))
})

test('the reference says who reads in which language, and that projects no longer do', async (t) => {
  const app = await build(t, { DOCS_ENABLED: 'true' })

  const document = await spec(app)
  const body = (path: string, method: string) =>
    document.paths[path][method].requestBody.content['application/json'].schema
  const reply = (path: string, method: string, status: string) =>
    document.paths[path][method].responses[status].content['application/json'].schema
  const languages = (schema: any) =>
    schema.properties.language.anyOf.map((option: any) => option.enum[0]).sort()

  // An address cannot be added without one; it can be changed later.
  const addRecipient = body('/api/recipients/', 'post')
  assert.ok(addRecipient.required.includes('language'))
  assert.deepStrictEqual(languages(addRecipient), ['en', 'mn'])
  assert.ok(body('/api/recipients/{id}', 'patch').properties.language)
  assert.ok(!(body('/api/recipients/{id}', 'patch').required ?? []).includes('language'))
  assert.ok(reply('/api/recipients/', 'post', '201').required.includes('language'))

  // A person has one whether or not anybody chose it.
  const invite = body('/api/users/', 'post')
  assert.ok(invite.properties.language)
  assert.ok(!invite.required.includes('language'))
  assert.ok(body('/api/users/{id}', 'patch').properties.language)
  assert.ok(reply('/api/users/', 'post', '201').properties.user.required.includes('language'))
  assert.ok(reply('/api/auth/me', 'get', '200').required.includes('language'))

  // Nowhere a project is written or read.
  const projectSchemas = JSON.stringify([
    document.paths['/api/projects/'].post,
    document.paths['/api/projects/{id}'].get,
    document.paths['/api/projects/{id}'].patch
  ])
  assert.ok(!projectSchemas.includes('reportLanguage'))
  assert.ok(!JSON.stringify(document).includes('reportLanguage'))
})
