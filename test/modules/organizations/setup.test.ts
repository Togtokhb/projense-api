import { test } from 'node:test'
import * as assert from 'node:assert'
import { build, resetDatabase, sessionToken } from '../../helper'
import { CHANNELS } from '../../../src/modules/mail'
import { ChannelMessage } from '../../../src/modules/mail/types'
import { hashToken } from '../../../src/modules/organizations/organization-invitation.model'
import { inviteOrganization } from '../../../src/modules/organizations/organization-invitation.service'
import { setupInvitationSubject } from '../../../src/modules/mail/templates/setup-invitation'
import { Language } from '../../../src/shared/language'

const ACCEPT = { name: 'B. Ganbold', password: 'a-real-password-here' }

/**
 * The only way an organization comes into being.
 *
 * There is no registration route. An operator issues an invitation from the
 * command line, and the organization is created when somebody answers it.
 */
async function setup (t: any) {
  const app = await build(t)
  await resetDatabase(app)

  const sent: ChannelMessage[] = []
  const send = CHANNELS.email.send
  const isConfigured = CHANNELS.email.isConfigured
  CHANNELS.email.send = async (message) => { sent.push(message) }
  CHANNELS.email.isConfigured = () => true
  t.after(() => {
    CHANNELS.email.send = send
    CHANNELS.email.isConfigured = isConfigured
  })

  const invite = (organizationName = 'Мобиком', email = 'ceo@mobicom.mn', language: Language = 'mn') =>
    inviteOrganization(app, { organizationName, email, language })

  return { app, sent, invite }
}

test('an invitation writes nothing but the invitation', async (t) => {
  const { app, sent, invite } = await setup(t)

  await invite()

  // Creating the organization here would leave a half-built one behind
  // whenever nobody answered, holding its name while it sat there.
  assert.strictEqual(await app.models.Organization.countDocuments(), 0)
  assert.strictEqual(await app.models.User.countDocuments(), 0)
  assert.strictEqual(await app.models.OrganizationInvitation.countDocuments(), 1)

  assert.strictEqual(sent.length, 1)
  assert.match(sent[0].text, /\/setup\//)
})

test('the token is never stored, only its hash', async (t) => {
  const { app, invite } = await setup(t)

  const { token } = await invite()
  const [row] = await app.models.OrganizationInvitation.find({})

  // A copy of the database must not be a set of keys to every account it could
  // create.
  assert.notStrictEqual(row.tokenHash, token)
  assert.strictEqual(row.tokenHash, hashToken(token))
})

test('the link says which organization it is for before asking anything', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite()

  const page = await app.inject({ url: `/api/auth/setup/${token}` })

  assert.strictEqual(page.statusCode, 200)
  assert.strictEqual(page.json().organizationName, 'Мобиком')
  assert.strictEqual(page.json().email, 'ceo@mobicom.mn')
})

test('answering creates the organization, its administrator, and a session', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite()

  const accepted = await app.inject({
    url: `/api/auth/setup/${token}`,
    method: 'POST',
    payload: ACCEPT
  })

  assert.strictEqual(accepted.statusCode, 200)
  // The session arrives as a cookie and nowhere else.
  assert.ok(sessionToken(accepted))
  assert.strictEqual(accepted.json().token, undefined)

  const session = accepted.json().user
  assert.strictEqual(session.organization.name, 'Мобиком')
  assert.strictEqual(session.organization.slug, 'mobikom')
  assert.strictEqual(session.email, 'ceo@mobicom.mn')
  // The person supplies their own name: whoever issued the invitation knew the
  // company and the address, and often not who would answer.
  assert.strictEqual(session.name, 'B. Ganbold')
  // Assigned by the server. Nothing in the request says otherwise.
  assert.strictEqual(session.role, 'admin')

  // Signed in on the spot, and able to sign in again afterwards.
  const me = await app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${sessionToken(accepted)}` }
  })
  assert.strictEqual(me.statusCode, 200)

  const login = await app.inject({
    url: '/api/auth/login',
    method: 'POST',
    payload: { email: 'ceo@mobicom.mn', password: ACCEPT.password }
  })
  assert.strictEqual(login.statusCode, 200)
})

test('a link works once', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite()

  const first = await app.inject({
    url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT
  })
  assert.strictEqual(first.statusCode, 200)

  // A second organization from the same invitation is exactly what a stateless
  // token would have allowed.
  const second = await app.inject({
    url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT
  })
  assert.strictEqual(second.statusCode, 404)
  assert.strictEqual(await app.models.Organization.countDocuments(), 1)
})

test('an expired link says so, rather than pretending it never existed', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite()

  await app.models.OrganizationInvitation.updateOne({}, { expiresAt: new Date(Date.now() - 1000) })

  // The remedy is a new link, not a closer look at this one.
  const response = await app.inject({
    url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT
  })
  assert.strictEqual(response.statusCode, 410)
  assert.strictEqual(await app.models.Organization.countDocuments(), 0)
})

test('a fresh invitation retires the one before it', async (t) => {
  const { app, invite } = await setup(t)

  const first = await invite()
  const second = await invite()

  assert.notStrictEqual(first.token, second.token)
  assert.strictEqual(await app.models.OrganizationInvitation.countDocuments(), 1)

  // Usually the first message was lost. If it was forwarded instead, it should
  // stop opening the door.
  assert.strictEqual((await app.inject({ url: `/api/auth/setup/${first.token}` })).statusCode, 404)
  assert.strictEqual((await app.inject({ url: `/api/auth/setup/${second.token}` })).statusCode, 200)
})

test('an invitation is refused for a name that already exists', async (t) => {
  const { app, invite } = await setup(t)

  await app.inject({
    url: `/api/auth/setup/${(await invite()).token}`, method: 'POST', payload: ACCEPT
  })

  // Told to the operator now, rather than leaving somebody to discover it
  // while choosing a password. Case is not identity here either.
  await assert.rejects(() => invite('МОБИКОМ', 'someone@else.mn'), /already exists/)
  assert.ok(app)
})

test('an invitation is refused for an address that already has an account', async (t) => {
  const { app, invite } = await setup(t)

  await app.inject({
    url: `/api/auth/setup/${(await invite()).token}`, method: 'POST', payload: ACCEPT
  })

  // Addresses identify an account across the whole product, so nobody can own
  // a second organization.
  await assert.rejects(() => invite('Юнител', 'CEO@mobicom.mn'), /already has an account/)
  assert.ok(app)
})

test('a short password is refused, and nothing is created', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite()

  const refused = await app.inject({
    url: `/api/auth/setup/${token}`,
    method: 'POST',
    payload: { name: 'B. Ganbold', password: 'short' }
  })

  assert.strictEqual(refused.statusCode, 400)
  assert.strictEqual(await app.models.Organization.countDocuments(), 0)
  // The link is unspent, so the same one still works.
  assert.strictEqual((await app.inject({ url: `/api/auth/setup/${token}` })).statusCode, 200)
})

test('without email configured no invitation is recorded', async (t) => {
  const app = await build(t)
  await resetDatabase(app)

  // An operator running this by hand is standing there, and an invitation
  // nobody receives is worse than a refusal.
  await assert.rejects(
    () => inviteOrganization(app, { organizationName: 'Мобиком', email: 'ceo@mobicom.mn', language: 'mn' }),
    /Email is not configured/
  )
})

test('there is no route that creates an organization', async (t) => {
  const { app } = await setup(t)

  // The whole point of the command line: no HTTP surface to attack, and
  // nothing that has to reach past the orgId filter every other query uses.
  for (const url of ['/api/auth/register', '/api/organizations', '/api/auth/signup']) {
    assert.strictEqual((await app.inject({ url, method: 'POST', payload: {} })).statusCode, 404, url)
  }
})

test('an address claimed since the invitation went out does not burn the link', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite('МатерКод', 'ceo@matercode.mn')

  // An invitation can be outlived by its own address: somebody invited to
  // start an organization may be added to a different one before they answer.
  await app.models.Organization.create({ name: 'Somewhere else', slug: 'elsewhere' })
  await app.models.User.create({
    orgId: (await app.models.Organization.findOne({ slug: 'elsewhere' }))!._id,
    email: 'ceo@matercode.mn',
    passwordHash: 'set-by-another-invitation',
    name: 'The same person',
    role: 'viewer'
  })

  const refused = await app.inject({
    url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT
  })
  assert.strictEqual(refused.statusCode, 409)

  // Nothing was created, and — the point of this test — the link is unspent.
  // Discovering the clash after marking the token used would leave the person
  // with neither an account nor a way back in.
  assert.strictEqual(await app.models.Organization.countDocuments({ name: 'МатерКод' }), 0)
  const invitation = await app.models.OrganizationInvitation.findOne({ email: 'ceo@matercode.mn' })
  assert.strictEqual(invitation!.usedAt, undefined)

  // So once the clash is resolved, the same link still works.
  await app.models.User.deleteOne({ email: 'ceo@matercode.mn' })
  const accepted = await app.inject({
    url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT
  })
  assert.strictEqual(accepted.statusCode, 200)
})

test('the page behind the link says so too, before asking for anything', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite('МатерКод', 'ceo@matercode.mn')

  await app.models.Organization.create({ name: 'Somewhere else', slug: 'elsewhere' })
  await app.models.User.create({
    orgId: (await app.models.Organization.findOne({ slug: 'elsewhere' }))!._id,
    email: 'ceo@matercode.mn',
    passwordHash: 'set-by-another-invitation',
    name: 'The same person',
    role: 'viewer'
  })

  // Told when the page loads rather than after a password has been chosen.
  const page = await app.inject({ url: `/api/auth/setup/${token}` })
  assert.strictEqual(page.statusCode, 409)
})

test('the setup invitation goes out in the language the operator named', async (t) => {
  const { sent, invite } = await setup(t)

  await invite('Мобиком', 'ceo@mobicom.mn', 'en')

  // Nobody exists yet to have said what they read, so it is asked for rather
  // than assumed.
  assert.strictEqual(
    sent[0].subject,
    setupInvitationSubject({ organizationName: 'Мобиком', language: 'en', appUrl: '', token: '' })
  )
  assert.notStrictEqual(
    sent[0].subject,
    setupInvitationSubject({ organizationName: 'Мобиком', language: 'mn', appUrl: '', token: '' })
  )
})

test('the first administrator reads in the language the invitation was issued in', async (t) => {
  const { app, invite } = await setup(t)
  const { token } = await invite('Мобиком', 'ceo@mobicom.mn', 'en')

  const accepted = await app.inject({ url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT })
  assert.strictEqual(accepted.statusCode, 200)

  const admin = await app.models.User.findOne({ email: 'ceo@mobicom.mn' })
  assert.strictEqual(admin!.language, 'en')
})

test('an invitation issued before the language was asked for still opens, in Mongolian', async (t) => {
  const { app, invite } = await setup(t)
  // Issued in English, so 'mn' below can only come from the user model's default.
  const { token } = await invite('Мобиком', 'ceo@mobicom.mn', 'en')

  // Outstanding links issued by the earlier command carry no language.
  await app.models.OrganizationInvitation.updateOne({ tokenHash: hashToken(token) }, { $unset: { language: 1 } })

  const accepted = await app.inject({ url: `/api/auth/setup/${token}`, method: 'POST', payload: ACCEPT })
  assert.strictEqual(accepted.statusCode, 200)

  const admin = await app.models.User.findOne({ email: 'ceo@mobicom.mn' })
  assert.strictEqual(admin!.language, 'mn')
})
