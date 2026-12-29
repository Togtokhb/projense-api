import { test } from 'node:test'
import * as assert from 'node:assert'
import { invitationText } from '../../../src/modules/mail/templates/invitation'
import { passwordResetText } from '../../../src/modules/mail/templates/password-reset'
import {
  unsubscribeLink,
  verificationHtml,
  verificationText
} from '../../../src/modules/mail/templates/subscription'
import { DigestData, digestText } from '../../../src/modules/mail/templates/digest'

const APP_URL = 'https://app.projense.test'

/**
 * Every link in a message opens a page, never an endpoint.
 *
 * The API lives under `/api` on the same host. A link that pointed at it would
 * hand somebody a page of JSON, or a 401 — which is exactly what these did
 * before the interface existed to receive them.
 */
test('an invitation opens the page that asks for a password', async () => {
  const text = invitationText({
    name: 'B. Sarnai',
    organizationName: 'Alpha',
    invitedBy: 'B. Ganbold',
    roleLabel: 'Менежер',
    language: 'mn',
    appUrl: APP_URL,
    token: 'a-token'
  })

  assert.match(text, /https:\/\/app\.projense\.test\/invite\/a-token/)
  assert.doesNotMatch(text, /\/api\//)
})

test('an invitation names the person it is for, and the one who sent it', async () => {
  const text = invitationText({
    name: 'B. Sarnai',
    organizationName: 'Alpha',
    invitedBy: 'B. Ganbold',
    roleLabel: 'Менежер',
    language: 'mn',
    appUrl: APP_URL,
    token: 'a-token'
  })

  // Two different people, and the message has to keep them apart: the greeting
  // is the reader, and the sentence after it is who asked for them. Somebody
  // who is not the person meant should be able to see that at a glance rather
  // than work it out from the link.
  assert.match(text, /Сайн байна уу, B\. Sarnai/)
  assert.match(text, /B\. Ganbold таныг/)
  assert.match(text, /Менежер эрхээр/)
  assert.match(text, /Alpha байгууллагын/)
})

test('a password reset opens a page', async () => {
  const text = passwordResetText({
    name: 'B. Ganbold',
    language: 'mn',
    appUrl: APP_URL,
    token: 'a-token'
  })

  assert.match(text, /https:\/\/app\.projense\.test\/reset-password\/a-token/)
  assert.doesNotMatch(text, /\/api\//)
})

test('the two links a recipient is given open pages', async () => {
  const confirm = verificationText({
    name: 'B. Ganbold',
    organizationName: 'Alpha',
    language: 'mn',
    appUrl: APP_URL,
    token: 'a-token'
  })
  assert.match(confirm, /https:\/\/app\.projense\.test\/verify-email\/a-token\?lang=mn/)

  const leaving = unsubscribeLink('mn', APP_URL, 'another-token')
  assert.match(leaving.text, /https:\/\/app\.projense\.test\/unsubscribe\/another-token\?lang=mn/)
  assert.match(leaving.html, /https:\/\/app\.projense\.test\/unsubscribe\/another-token\?lang=mn/)
})

test('a link opens its page in the language the mail was written in', async () => {
  const data = {
    name: 'B. Ganbold',
    organizationName: 'Alpha',
    language: 'en' as const,
    appUrl: APP_URL,
    token: 'a-token'
  }
  assert.match(verificationText(data), /\/verify-email\/a-token\?lang=en$/m)
  assert.match(verificationHtml(data), /href="[^"]*\/verify-email\/a-token\?lang=en"/)

  const leaving = unsubscribeLink('en', APP_URL, 'another-token')
  assert.match(leaving.text, /\/unsubscribe\/another-token\?lang=en$/)
  assert.match(leaving.html, /href="[^"]*\/unsubscribe\/another-token\?lang=en"/)
})

test('a report links to the project page', async () => {
  const data: DigestData = {
    projectName: '112 System',
    projectId: '6a9f0000000000000000000a',
    language: 'mn',
    appUrl: APP_URL,
    periodLabel: '2026-08-29 — 2026-09-04',
    health: 'at_risk',
    signals: [],
    stale: false,
    metrics: { progressRatio: 0.5 },
    changes: [],
    insights: []
  }

  const text = digestText(data)

  assert.match(text, /https:\/\/app\.projense\.test\/projects\/6a9f0000000000000000000a/)
  assert.doesNotMatch(text, /\/api\//)
})
