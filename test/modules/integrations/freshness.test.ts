import { test } from 'node:test'
import * as assert from 'node:assert'
import { STALE_AFTER_HOURS, isStale } from '../../../src/modules/integrations/freshness'

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)

test('a project with no connection is not stale', () => {
  // There is nothing to refresh, so nothing can be out of date. Calling it
  // stale would put a warning on every project the day it is created.
  assert.strictEqual(isStale([]), false)
})

test('a connection that has never synced is stale', () => {
  // The case the old metric got backwards: with no timestamp it wrote no
  // measurement at all, which read as perfectly fresh.
  assert.strictEqual(isStale([{ lastSuccessfulSyncAt: undefined }]), true)
})

test('the threshold is crossed, not approached', () => {
  assert.strictEqual(isStale([{ lastSuccessfulSyncAt: hoursAgo(STALE_AFTER_HOURS - 1) }]), false)
  assert.strictEqual(isStale([{ lastSuccessfulSyncAt: hoursAgo(STALE_AFTER_HOURS + 1) }]), true)
})

test('the oldest connection decides', () => {
  // One stale source makes the whole picture stale: the figures are read side
  // by side, and the reader cannot tell which came from where.
  assert.strictEqual(isStale([
    { lastSuccessfulSyncAt: hoursAgo(1) },
    { lastSuccessfulSyncAt: hoursAgo(STALE_AFTER_HOURS + 1) }
  ]), true)

  assert.strictEqual(isStale([
    { lastSuccessfulSyncAt: hoursAgo(1) },
    { lastSuccessfulSyncAt: hoursAgo(2) }
  ]), false)
})
