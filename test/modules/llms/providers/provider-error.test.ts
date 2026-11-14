import { test } from 'node:test'
import * as assert from 'node:assert'
import { providerMessage } from '../../../../src/modules/llms/providers/provider-error'

/**
 * The strings below are what the providers actually sent, taken from a real
 * call with a deliberately wrong key.
 *
 * The result is stored on the connection as `lastError` and shown in a form,
 * so it is the sentence somebody reads days later while working out what is
 * wrong with a key they typed.
 */

test('an Anthropic refusal keeps its own words and nothing else', async () => {
  const raw = new Error(
    '401 {"type":"error","error":{"type":"authentication_error",' +
    '"message":"invalid x-api-key"},"request_id":"req_011CerCRvnou4S1oegUgVcCZ"}\n\n' +
    'Troubleshooting URL: https://docs.langchain.com/oss/javascript/langchain/errors/MODEL_AUTHENTICATION/'
  )

  // The status, the envelope, the request id and LangChain's documentation
  // link are all about something other than the mistake that was made.
  assert.strictEqual(providerMessage(raw), 'invalid x-api-key')
})

test('an OpenAI refusal is already a sentence, and is left as one', async () => {
  const raw = new Error(
    '401 Incorrect API key provided: sk-not-a************-all. You can find your ' +
    'API key at https://platform.openai.com/account/api-keys.\n\n' +
    'Troubleshooting URL: https://docs.langchain.com/x'
  )

  const message = providerMessage(raw)

  assert.match(message, /^Incorrect API key provided/)
  assert.doesNotMatch(message, /Troubleshooting/)
  // The provider masked the key itself; nothing here needs to.
  assert.match(message, /sk-not-a\*+-all/)
})

test('a refusal about the request rather than the key still reads plainly', async () => {
  const raw = new Error(
    '400 {"type":"error","error":{"type":"invalid_request_error","message":' +
    '"temperature is not supported for claude-opus-5 when set to non-default values"}}'
  )

  assert.strictEqual(
    providerMessage(raw),
    'temperature is not supported for claude-opus-5 when set to non-default values'
  )
})

test('a plain error is passed through untouched', async () => {
  // A network failure has no envelope to unwrap.
  assert.strictEqual(providerMessage(new Error('fetch failed')), 'fetch failed')
})

test('an error that says nothing is admitted rather than shown blank', async () => {
  for (const nothing of [new Error(''), new Error('   '), undefined, null, 'not an error']) {
    assert.strictEqual(providerMessage(nothing), 'The provider did not say why it refused')
  }
})

test('an enormous refusal is cut', async () => {
  const message = providerMessage(new Error('x'.repeat(5000)))

  // It is written to the database and rendered in a form, so a provider having
  // a bad day must not be able to put ten kilobytes in either.
  assert.ok(message.length <= 300, `was ${message.length}`)
  assert.match(message, /…$/)
})

test('malformed JSON does not lose the message around it', async () => {
  const raw = new Error('503 {"error": {"message": "upstream unavailable"')

  // Unparseable, so the text is used as it stands rather than discarded.
  assert.strictEqual(providerMessage(raw), '{"error": {"message": "upstream unavailable"')
})
