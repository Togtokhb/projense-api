import { createHash } from 'node:crypto'

/** A stable fingerprint of whatever is about to be written. */
export function hashOf (value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}

/**
 * Splits fields into the ones to write and the ones to remove.
 *
 * A field that is absent this time must be cleared, not left alone: once an
 * update is approved the source stops reporting a pending decision, and a stale
 * value would keep saying work is waiting when it is not. `$set` ignores
 * `undefined`, so those fields have to be moved into `$unset` explicitly.
 */
export function splitFields (fields: Record<string, unknown>) {
  const set: Record<string, unknown> = {}
  const unset: Record<string, ''> = {}

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) unset[key] = ''
    else set[key] = value
  }

  return { set, unset }
}
