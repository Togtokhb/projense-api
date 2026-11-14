import { describe, test } from 'node:test'
import * as assert from 'node:assert'
import { build } from '../../helper'
import { CHANNELS, mailConfig, resolveChannel } from '../../../src/modules/mail'

test('email is used when the deployment has what it needs', async () => {
  const { channel, usable } = resolveChannel('email', {
    resendApiKey: 're_test',
    mailFrom: 'Projense <no-reply@projense.test>'
  })

  assert.strictEqual(channel.name, 'email')
  assert.strictEqual(usable, true)
})

test('without a key the message is recorded rather than sent', async () => {
  const { channel, usable } = resolveChannel('email', { resendApiKey: '', mailFrom: 'a@b.c' })

  // Falling back rather than failing keeps a missing mail service from stopping
  // a sync, and the delivery is marked skipped so the gap is visible.
  assert.strictEqual(channel.name, 'log')
  assert.strictEqual(usable, false)
})

test('a key with nothing but spaces counts as no key', async () => {
  assert.strictEqual(CHANNELS.email.isConfigured({ resendApiKey: '   ', mailFrom: 'a@b.c' }), false)
  assert.strictEqual(CHANNELS.email.isConfigured({ resendApiKey: 're_x', mailFrom: '  ' }), false)
})

test('an unknown channel falls back to the log', async () => {
  const { channel } = resolveChannel('carrier-pigeon', {})

  assert.strictEqual(channel.name, 'log')
})

test('the mail settings are read from the deployment in one place', async (t) => {
  const app = await build(t, {
    RESEND_API_KEY: 're_test_key',
    MAIL_FROM: 'Projense <no-reply@projense.test>'
  })

  // Built in four separate files before this module existed, so a fifth
  // setting — a reply-to address, a sending domain — would have had to be
  // remembered in all of them.
  assert.deepStrictEqual(mailConfig(app), {
    transport: 'resend',
    mailFrom: 'Projense <no-reply@projense.test>',
    resendApiKey: 're_test_key',
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    smtpPassword: ''
  })

  assert.strictEqual(resolveChannel('email', mailConfig(app)).usable, true)
})

test('without a key the same settings resolve to the log', async (t) => {
  const app = await build(t, { RESEND_API_KEY: '' })

  // A deployment with no mail service records what it would have sent rather
  // than failing, and the delivery is marked skipped so the gap is visible.
  assert.strictEqual(resolveChannel('email', mailConfig(app)).usable, false)
  assert.strictEqual(resolveChannel('email', mailConfig(app)).channel.name, 'log')
})

describe('choosing how mail leaves', () => {
  const smtp = {
    transport: 'smtp' as const,
    mailFrom: 'Projense <you@gmail.com>',
    smtpHost: 'smtp.gmail.com',
    smtpPort: 587,
    smtpUser: 'you@gmail.com',
    smtpPassword: 'an-app-password'
  }

  test('a deployment with a relay is configured without a Resend key', async () => {
    // The case this exists for: a customer on their own hardware whose mail
    // may not leave for a cloud service, and a developer whose sending domain
    // is verified nowhere.
    assert.strictEqual(resolveChannel('email', smtp).usable, true)
    assert.strictEqual(resolveChannel('email', smtp).channel.name, 'email')
  })

  test('a server and a sender are what is required', async () => {
    for (const missing of ['smtpHost', 'mailFrom'] as const) {
      const config = { ...smtp, [missing]: '' }

      assert.strictEqual(resolveChannel('email', config).usable, false, missing)
      assert.strictEqual(resolveChannel('email', config).channel.name, 'log', missing)
    }
  })

  test('a relay that wants no credentials is a working deployment', async () => {
    // An ordinary arrangement: a company's own internal relay, and the catcher
    // a developer runs on their laptop. Requiring a password would rule both
    // of them out.
    const anonymous = { ...smtp, smtpUser: '', smtpPassword: '' }

    assert.strictEqual(resolveChannel('email', anonymous).usable, true)
  })

  test('half a credential is somebody who stopped filling the form in', async () => {
    // Not an anonymous relay. Caught while the settings are being written
    // rather than when a report is due.
    for (const half of [{ smtpPassword: '' }, { smtpUser: '' }]) {
      const config = { ...smtp, ...half }

      assert.strictEqual(resolveChannel('email', config).usable, false, JSON.stringify(half))
    }
  })

  test('the transport is the one named, not the one with credentials', async () => {
    // Both filled in, `resend` asked for: an operator who left an old key
    // beside a new password should be able to read which is in use.
    const both = { ...smtp, transport: 'resend' as const, resendApiKey: '' }
    assert.strictEqual(resolveChannel('email', both).usable, false)

    const resend = { transport: 'resend' as const, resendApiKey: 're_x', mailFrom: 'a@b.c' }
    assert.strictEqual(resolveChannel('email', resend).usable, true)

    // And an SMTP deployment is not saved by a Resend key sitting beside it.
    const stale = { ...smtp, smtpPassword: '', resendApiKey: 're_x' }
    assert.strictEqual(resolveChannel('email', stale).usable, false)
  })

  test('no transport named means the one most deployments use', async () => {
    const config = { resendApiKey: 're_x', mailFrom: 'a@b.c' }

    assert.strictEqual(resolveChannel('email', config).usable, true)
  })

  test('the settings a deployment was given reach the channel', async (t) => {
    // Every value is named, none inherited. A test that read them from the
    // developer's own `.env` would print whatever is in there — a real API key
    // among it — into the diff the moment it failed.
    const app = await build(t, {
      MAIL_TRANSPORT: 'smtp',
      RESEND_API_KEY: '',
      MAIL_FROM: 'Projense <you@gmail.com>',
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '587',
      SMTP_USER: 'you@gmail.com',
      SMTP_PASSWORD: 'an-app-password'
    })

    assert.deepStrictEqual(mailConfig(app), {
      transport: 'smtp',
      mailFrom: 'Projense <you@gmail.com>',
      resendApiKey: '',
      smtpHost: 'smtp.gmail.com',
      smtpPort: 587,
      smtpUser: 'you@gmail.com',
      smtpPassword: 'an-app-password'
    })

    assert.strictEqual(resolveChannel('email', mailConfig(app)).usable, true)
  })

  test('an unknown transport falls back rather than throwing', async () => {
    // The config schema refuses one at boot, so nothing should reach this. It
    // answers rather than crashing because a settings mistake should not take
    // the whole application down at the moment a report is due.
    const config = { transport: 'carrier-pigeon' as never, resendApiKey: 're_x', mailFrom: 'a@b.c' }

    assert.strictEqual(resolveChannel('email', config).usable, true)
  })
})
