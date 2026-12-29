// This file contains code that we reuse between our tests.
import * as path from 'node:path'
import * as test from 'node:test'
import mongoose from 'mongoose'
const helper = require('fastify-cli/helper.js')
const { SESSION_COOKIE } = require('../src/plugins/auth')
const { trustProxyFrom } = require('../src/shared/trust-proxy')

export type TestContext = {
  after: typeof test.after
}

const AppPath = path.join(__dirname, '..', 'src', 'app.ts')

/**
 * The environment as it was before any instance was built.
 *
 * `build` writes settings into `process.env`, because that is where the
 * application reads them. Without a baseline to return to, a value one test
 * asked for stays set for every instance built afterwards in the same process
 * — so a test that means to run without an API key quietly runs with one.
 */
const baseEnv = { ...process.env }

// Fill in this config with all the configurations
// needed for testing the application
function config () {
  return {
    skipOverride: true // Register our application with fastify-plugin
  }
}

/**
 * Fastify's own settings, which the helper takes separately from the plugin
 * options above.
 *
 * The same allowance the application asks for in production: four test
 * processes compiling and loading the LLM stack at once regularly pass
 * Fastify's ten-second default, and a boot that times out leaves an instance
 * that nothing can close.
 */
function serverOptions () {
  return { pluginTimeout: 30_000, trustProxy: trustProxyFrom(process.env.TRUST_PROXY) }
}

/**
 * A database of this process's own.
 *
 * Test files run in parallel processes and each clears the collections it uses,
 * so sharing one database means clearing another worker's fixtures mid-test.
 * An override names the server; the process still gets its own database on it.
 */
function testDatabaseUri (): string {
  const base = process.env.TEST_MONGODB_URI
  if (!base) return `mongodb://127.0.0.1:27017/projense_test_${process.pid}`

  const url = new URL(base)
  const database = url.pathname.replace(/^\//, '') || 'projense_test'
  url.pathname = `/${database}_${process.pid}`

  return url.toString()
}

/**
 * One application per test file, rather than one per test.
 *
 * Building an instance opens a database connection and creates the indexes of
 * every model, which is a few hundred milliseconds — negligible once, but the
 * dominant cost across two hundred tests, and enough concurrent load for
 * Mongoose's operation buffer to time out on unrelated tests. Tests reset the
 * data they depend on instead, which is what they already did.
 *
 * A test that needs different configuration gets its own instance, since the
 * settings are read once at boot.
 */
let shared: any

/**
 * Every instance this process has built, including one whose boot did not
 * finish being usable.
 *
 * An instance that fails on its first query is never returned to the test, so
 * nothing closes it, and its database sockets keep the worker alive after the
 * last test has run — the whole suite then waits on a process that has nothing
 * left to do.
 */
const built: any[] = []

// Registered while this module is imported, before any test runs: a hook
// registered from inside a test would close the shared instance as soon as that
// test finished, and an instance left open would keep the process alive.
//
// The database is dropped through a connection of its own rather than through
// an instance, because a file whose every test asks for its own configuration
// never builds the shared one — and its database would then be left behind.
test.after(async () => {
  shared = undefined

  for (const app of built.splice(0)) {
    await app.close().catch(() => {})
  }

  const connection = await mongoose.createConnection(testDatabaseUri()).asPromise()
  await connection.dropDatabase().catch(() => {})
  await connection.close()
})

async function build (t: TestContext, env: Record<string, string> = {}) {
  // Requiring fastify-cli already loaded .env into process.env, so these are
  // overwritten unconditionally: tests must never reach the development
  // database. Test files run in parallel processes, so each process also gets
  // a database of its own. `env` lets a test opt into a different value.
  const applyEnv = () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in baseEnv)) delete process.env[key]
    }
    Object.assign(process.env, baseEnv)

    process.env.MONGODB_URI = env.MONGODB_URI ?? testDatabaseUri()
    process.env.JWT_SECRET = env.JWT_SECRET ?? 'test-secret-value-that-is-long-enough-32'
    process.env.CREDENTIAL_KEY = env.CREDENTIAL_KEY ?? '0'.repeat(64)
    // Tests call the scheduler's tick directly; a timer per built instance
    // would fire syncs underneath unrelated tests.
    process.env.SCHEDULER_ENABLED = env.SCHEDULER_ENABLED ?? 'false'
    // The stub provider runs on loopback, which a deployment only reaches when
    // an operator permits it. Tests are that operator.
    process.env.OUTBOUND_ALLOWED_HOSTS = env.OUTBOUND_ALLOWED_HOSTS ?? '127.0.0.1,localhost'
    // Tests register and sign in far more often than a real caller; the limit
    // itself is checked by a test that turns it back on.
    process.env.RATE_LIMIT_ENABLED = env.RATE_LIMIT_ENABLED ?? 'false'
    process.env.TRUST_PROXY = env.TRUST_PROXY ?? ''

    // Mail is set the same way and for the same reason as the database above:
    // a test must not behave differently because of what a developer happens
    // to have in their own `.env`. No mail by default, which is what most
    // tests assume; the ones that need it either name a key or stub the
    // channel.
    process.env.MAIL_TRANSPORT = env.MAIL_TRANSPORT ?? 'resend'
    process.env.RESEND_API_KEY = env.RESEND_API_KEY ?? ''
    process.env.SMTP_HOST = env.SMTP_HOST ?? ''
    process.env.SMTP_PORT = env.SMTP_PORT ?? '587'
    process.env.SMTP_USER = env.SMTP_USER ?? ''
    process.env.SMTP_PASSWORD = env.SMTP_PASSWORD ?? ''
    process.env.MAIL_FROM = env.MAIL_FROM ?? 'Projense <no-reply@projense.test>'

    // Anything else the test asked for, so settings read only at boot — an API
    // key, a time zone — can be varied per instance.
    for (const [key, value] of Object.entries(env)) {
      process.env[key] = value
    }
  }

  applyEnv()

  const custom = Object.keys(env).length > 0

  if (!custom && shared) return shared

  // you can set all the options supported by the fastify CLI command
  const argv = [AppPath]

  // fastify-plugin ensures that all decorators
  // are exposed for testing purposes, this is
  // different from the production setup
  const app = await helper.build(argv, config(), serverOptions())
  built.push(app)

  if (custom) {
    // Belongs to the one test that asked for it.
    t.after(async () => {
      await app.close()
      const index = built.indexOf(app)
      if (index >= 0) built.splice(index, 1)
    })
    return app
  }

  shared = app
  return app
}

/**
 * Removes all documents from the test database. Call it at the start of any
 * test that depends on a known state; tests share one database.
 */
async function resetDatabase (app: any) {
  const collections = await app.mongo.db.collections()
  await Promise.all(collections.map((c: any) => c.deleteMany({})))
}

/**
 * Creates an organization with one user in the given role and returns a token
 * for it. Used by tests that need a caller other than the one that set the
 * organization up.
 */
async function signIn (app: any, options: { org?: string; role?: string; email?: string } = {}) {
  const orgName = options.org ?? 'Test Org'
  const role = options.role ?? 'admin'
  const email = options.email ?? `${role}-${orgName.toLowerCase().replace(/\W+/g, '-')}@example.com`

  let organization = await app.models.Organization.findOne({ name: orgName })
  if (!organization) {
    organization = await app.models.Organization.create({
      name: orgName,
      slug: orgName.toLowerCase().replace(/\W+/g, '-')
    })
  }

  const user = await app.models.User.create({
    orgId: organization._id,
    email,
    // Not a real credential: these tests authenticate with the returned token.
    passwordHash: 'unused-in-token-based-tests',
    name: `${role} user`,
    role
  })

  const token = app.jwt.sign({
    sub: user._id.toHexString(),
    orgId: organization._id.toHexString(),
    role
  })

  return { token, user, organization, headers: { authorization: `Bearer ${token}` } }
}

/**
 * Connects a model for an organization, writing the row directly.
 *
 * The service proves a key against the provider before storing it; tests that
 * are about something else should not have to stand that up, so they insert
 * the connection the same way an administrator's successful call would leave it.
 */
async function connectLlm (
  app: any,
  orgId: any,
  options: { provider?: string; model?: string; apiKey?: string } = {}
) {
  const { encryptJson, maskTail, keyRing } = require('../src/shared/crypto')
  const ring = keyRing(process.env.CREDENTIAL_KEY ?? '0'.repeat(64))
  const apiKey = options.apiKey ?? 'sk-test-0000000000004f2a'

  return app.models.Llm.create({
    orgId,
    provider: options.provider ?? 'claude',
    model: options.model ?? 'claude-sonnet-5',
    credentials: encryptJson(ring, { apiKey }),
    credentialHint: maskTail(apiKey),
    status: 'active'
  })
}

/**
 * An organization and its first administrator, the way the product creates
 * them.
 *
 * There is no registration route: an operator issues an invitation and the
 * person at the other end sets a password. Tests that need a real account —
 * one that can sign in, change its password, be told apart from a wrong
 * password — go through that flow rather than around it, so what they exercise
 * is what happens in production.
 *
 * The channel is stubbed for the duration of the call — silent, and counted as
 * configured. Setting an API key in the environment instead would reach the
 * network, and would also make the deployment look mail-capable to the tests
 * that check what happens when it is not.
 */
interface SignUpOptions {
  org?: string;
  email?: string;
  name?: string;
  password?: string;
}

async function signUp (app: any, options: SignUpOptions = {}) {
  const { CHANNELS } = require('../src/modules/mail')
  const { inviteOrganization } = require('../src/modules/organizations/organization-invitation.service')

  const send = CHANNELS.email.send
  const isConfigured = CHANNELS.email.isConfigured
  CHANNELS.email.send = async () => {}
  CHANNELS.email.isConfigured = () => true

  let token: string
  try {
    const issued = await inviteOrganization(app, {
      organizationName: options.org ?? 'Test Org',
      email: options.email ?? 'owner@example.com',
      language: 'mn'
    })
    token = issued.token
  } finally {
    CHANNELS.email.send = send
    CHANNELS.email.isConfigured = isConfigured
  }

  const response = await app.inject({
    url: `/api/auth/setup/${token}`,
    method: 'POST',
    payload: {
      name: options.name ?? 'Test Owner',
      password: options.password ?? 'a-real-password-here'
    }
  })

  return response
}

/**
 * The session a reply just handed out.
 *
 * It arrives only as a cookie: the token is deliberately absent from response
 * bodies, so a proxy that logs one, an error tracker, or a HAR file somebody
 * emails to support does not end up holding a working credential.
 */
function sessionToken (response: any): string {
  const cookie = response.cookies.find((entry: any) => entry.name === SESSION_COOKIE)
  if (!cookie?.value) throw new Error('the reply carried no session cookie')

  return cookie.value
}

export {
  config,
  build,
  resetDatabase,
  signIn,
  signUp,
  sessionToken,
  connectLlm
}
