import { test } from 'node:test'
import * as assert from 'node:assert'
import { isDuplicateKey, isDuplicateKeyOn } from '../../src/shared/mongo-errors'

/** What Mongo raises when a write collides with a unique index. */
function collision (keyPattern: Record<string, number>) {
  return Object.assign(new Error('E11000 duplicate key error'), { code: 11000, keyPattern })
}

test('a duplicate is recognised, and other errors are not', async () => {
  assert.strictEqual(isDuplicateKey(collision({ email: 1 })), true)
  assert.strictEqual(isDuplicateKey(new Error('something else')), false)
  assert.strictEqual(isDuplicateKey(Object.assign(new Error('x'), { code: 121 })), false)
  // `throw undefined` is legal, so a catch block can hold one. Asking what
  // went wrong must not itself go wrong.
  assert.strictEqual(isDuplicateKey(undefined), false)
  assert.strictEqual(isDuplicateKey(null), false)
  assert.strictEqual(isDuplicateKeyOn(undefined, 'email'), false)
})

test('the field says which index was hit', async () => {
  const onEmail = collision({ orgId: 1, email: 1 })

  assert.strictEqual(isDuplicateKeyOn(onEmail, 'email'), true)
  // Any field of a composite index identifies it, which is what the callers
  // with a multi-field index rely on.
  assert.strictEqual(isDuplicateKeyOn(onEmail, 'orgId'), true)
  assert.strictEqual(isDuplicateKeyOn(onEmail, 'unsubscribeToken'), false)
})

test('a collection with two unique indexes can tell them apart', async () => {
  // `recipients` is unique on both. Before the field was checked,
  // a token collision was reported as "that address is already on the list" —
  // a sentence about something that had not happened.
  const onToken = collision({ unsubscribeToken: 1 })

  assert.strictEqual(isDuplicateKey(onToken), true)
  assert.strictEqual(isDuplicateKeyOn(onToken, 'email'), false)
  assert.strictEqual(isDuplicateKeyOn(onToken, 'unsubscribeToken'), true)
})

test('a duplicate with no key pattern matches no field', async () => {
  // Some drivers and some versions omit it. Answering "yes" to every field
  // would put the guess back in.
  const bare = Object.assign(new Error('E11000'), { code: 11000 })

  assert.strictEqual(isDuplicateKey(bare), true)
  assert.strictEqual(isDuplicateKeyOn(bare, 'email'), false)
})
