import { test } from 'node:test'
import * as assert from 'node:assert'
import {
  decryptJson,
  decrypt,
  encrypt,
  encryptJson,
  fingerprint,
  keyRing,
  maskTail
} from '../../../src/shared/crypto'

const ring = keyRing('a'.repeat(64))

test('encrypt and decrypt round-trip a value', async () => {
  const encrypted = encrypt(ring, 'super-secret')

  assert.notStrictEqual(encrypted.ciphertext, 'super-secret')
  assert.strictEqual(decrypt(ring, encrypted), 'super-secret')
})

test('the same plaintext encrypts differently every time', async () => {
  const first = encrypt(ring, 'same-value')
  const second = encrypt(ring, 'same-value')

  // A fresh IV per call means identical secrets are not recognisable as equal.
  assert.notStrictEqual(first.ciphertext, second.ciphertext)
  assert.notStrictEqual(first.iv, second.iv)
})

test('a tampered ciphertext is rejected rather than silently decrypted', async () => {
  const encrypted = encrypt(ring, 'super-secret')
  const tampered = { ...encrypted, ciphertext: Buffer.from('tampered').toString('base64') }

  assert.throws(() => decrypt(ring, tampered))
})

test('a key that is not configured is named, not guessed at', async () => {
  const encrypted = encrypt(ring, 'super-secret')
  const other = keyRing('b'.repeat(64))

  // "Unable to authenticate data" would send somebody looking for a corrupted
  // record when the record is fine and the key is simply gone.
  assert.throws(() => decrypt(other, encrypted), /No key .* is configured/)
})

test('a value written by an older key still reads while that key is kept', async () => {
  const old = keyRing('b'.repeat(64))
  const written = encrypt(old, 'super-secret')

  // Both keys configured, the new one first: this is the window in which a key
  // is being replaced, and nothing stored under the old one may stop working.
  const both = keyRing(`${'a'.repeat(64)},${'b'.repeat(64)}`)

  assert.strictEqual(decrypt(both, written), 'super-secret')
  // And anything written now is written with the new key.
  assert.strictEqual(encrypt(both, 'x').keyId, fingerprint(Buffer.from('a'.repeat(64), 'hex')))
})

test('the key is named by a fingerprint, never by any part of itself', async () => {
  const hex = 'a'.repeat(64)
  const encrypted = encrypt(keyRing(hex), 'super-secret')

  // A prefix of the key would name it just as well and would put four bytes of
  // it in the database beside the data it protects.
  assert.strictEqual(encrypted.keyId.length, 12)
  assert.ok(!hex.startsWith(encrypted.keyId), 'the id is a slice of the key')
})

test('json values round-trip', async () => {
  const encrypted = encryptJson(ring, { username: 'tester', password: 'secret' })

  assert.deepStrictEqual(decryptJson(ring, encrypted), { username: 'tester', password: 'secret' })
})

test('a key of the wrong length is rejected', async () => {
  assert.throws(() => keyRing('abc'), /32 bytes/)
})

test('a masked key shows its last characters', async () => {
  // API keys share a fixed prefix, so the end is the part that says which key
  // is installed — and it is the part providers show in their own dashboards.
  assert.strictEqual(maskTail('sk-ant-api03-secret-4f2a'), '…4f2a')
  assert.strictEqual(maskTail('abc'), '***')
})
