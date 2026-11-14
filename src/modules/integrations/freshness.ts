import { Integration } from './integration.model'

/**
 * Beyond this a project's figures are too old to be stated as current.
 *
 * One threshold for the whole product: the verdict, the connection's own
 * screen and the weekly report all ask the same question, and two numbers for
 * one question drift apart.
 */
export const STALE_AFTER_HOURS = 48

/**
 * Whether a project's data is too old to read as current, asked now.
 *
 * Deliberately computed rather than stored: hours since an event is wrong the
 * moment it is written down, so only the event itself is kept.
 *
 * The oldest connection decides, closed ones included — a source nobody
 * refreshes is exactly the stale one. A project with no connection is not
 * stale: there is nothing to refresh.
 */
export function isStale (integrations: Pick<Integration, 'lastSuccessfulSyncAt'>[]): boolean {
  if (integrations.length === 0) return false

  const timestamps = integrations.map((integration) => integration.lastSuccessfulSyncAt)
  // Never synced at all is infinitely old, not fresh.
  if (timestamps.some((timestamp) => !timestamp)) return true

  const oldest = Math.min(...timestamps.map((timestamp) => timestamp!.getTime()))

  return Date.now() - oldest > STALE_AFTER_HOURS * 3_600_000
}
