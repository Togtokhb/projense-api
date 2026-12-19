import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'

/**
 * A sync must not overlap with itself on one connection; the claim is one
 * atomic update, and its timestamp is the proof needed to release it.
 * Decision: docs/decisions/0008-sync-lock-via-atomic-mongo-update.md
 */

/** A claim older than this is treated as abandoned by a crashed process. */
const STALE_AFTER_MS = 30 * 60 * 1000

export async function claimSync (
  fastify: FastifyInstance,
  integrationId: Types.ObjectId,
  orgId: Types.ObjectId,
  now: Date = new Date()
): Promise<Date | null> {
  const staleBefore = new Date(now.getTime() - STALE_AFTER_MS)

  const claimed = await fastify.models.Integration.findOneAndUpdate(
    {
      _id: integrationId,
      orgId,
      $or: [
        { syncingSince: { $exists: false } },
        // A process that died mid-run would otherwise block the connection for
        // good; the window is far longer than any real sync.
        { syncingSince: { $lt: staleBefore } }
      ]
    },
    { $set: { syncingSince: now } }
  )

  // The stamp, so the holder can prove the claim is still theirs when it ends.
  return claimed === null ? null : now
}

/**
 * Gives the connection back, but only if it is still ours to give.
 *
 * A run that overran the stale window has already been replaced. Unsetting the
 * field then would release somebody else's claim, and the next tick would start
 * a third run against a connection two are already working on.
 */
export async function releaseSync (
  fastify: FastifyInstance,
  integrationId: Types.ObjectId,
  claim: Date
): Promise<void> {
  await fastify.models.Integration.updateOne(
    { _id: integrationId, syncingSince: claim },
    { $unset: { syncingSince: '' } }
  )
}
