import { test } from 'node:test'
import * as assert from 'node:assert'
import { slugify } from '../../src/shared/slug'

/**
 * `slugify` is a pure function, so it is checked with strings alone.
 *
 * A slug identifies nothing: an organization is identified by its name, which
 * carries the unique index. This exists so anything that one day wants a
 * readable path has one, and so two Cyrillic names do not both come out as the
 * same placeholder.
 */

test('Mongolian Cyrillic becomes latin letters', async () => {
  assert.strictEqual(slugify('Мобиком'), 'mobikom')
  assert.strictEqual(slugify('Юнител'), 'yunitel')
  assert.strictEqual(slugify('Улаанбаатар хот'), 'ulaanbaatar-khot')
})

test('the letters Mongolian has and Russian does not are handled', async () => {
  // ө and ү lose their diacritics rather than keeping them: a slug has to
  // survive being typed, pasted and logged.
  assert.strictEqual(slugify('Хөгжлийн банк'), 'khogjliin-bank')
  assert.strictEqual(slugify('Төв аймаг'), 'tov-aimag')
  assert.strictEqual(slugify('Үндэсний дата центр'), 'undesnii-data-tsentr')
})

test('the Russian letters transliterate rather than disappearing', async () => {
  assert.strictEqual(slugify('Ёлка'), 'yolka')
  // The soft and hard signs stand for nothing on their own.
  assert.strictEqual(slugify('Щедрый Ъеръ'), 'schedryi-er')
})

test('two different Cyrillic names give two different slugs', async () => {
  // This is the point of the table. Before it, every Cyrillic name fell
  // through to the same placeholder.
  assert.notStrictEqual(slugify('Мобиком'), slugify('Юнител'))
})

test('latin names are left as they are, accents and all', async () => {
  assert.strictEqual(slugify('mobicom'), 'mobicom')
  // `é` decomposes to `e` plus a mark, and the mark is dropped rather than
  // left to become a dash.
  assert.strictEqual(slugify('Café Renée'), 'cafe-renee')
})

test('punctuation and spacing collapse into single dashes', async () => {
  assert.strictEqual(slugify('  Ажил   112  '), 'ajil-112')
  assert.strictEqual(slugify('Alpha — Beta'), 'alpha-beta')
})

test('a name with nothing to transliterate comes back empty', async () => {
  // The caller supplies the fallback. Returning one here would hide from the
  // caller that there was nothing to work with.
  assert.strictEqual(slugify('!!!'), '')
  assert.strictEqual(slugify('中国公司'), '')
  assert.strictEqual(slugify(''), '')
})

test('a long name is cut without leaving a trailing dash', async () => {
  const long = slugify('Хөгжлийн банкны төслийн удирдлагын нэгдсэн газар')

  assert.ok(long.length <= 48, `was ${long.length}`)
  assert.doesNotMatch(long, /-$/)
})

test('a slug is safe to put in a path', async () => {
  for (const name of ['Мобиком/Юнител', 'a?b=c&d', '../../etc', 'Ажил 112']) {
    // Nothing but lowercase letters, digits and single dashes comes out, so a
    // slug cannot carry a path segment or a query into a URL built from it.
    assert.match(slugify(name) || 'org', /^[a-z0-9]+(-[a-z0-9]+)*$/, name)
  }
})
