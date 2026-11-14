import fp from 'fastify-plugin'
import { FastifyInstance } from 'fastify'
import { Types } from 'mongoose'
import { localDateKey, localTime } from '../shared/time'
import { MAX_ATTEMPTS, retryDelayMs } from '../shared/retry'
import { runSync } from '../modules/integrations/sync/sync.service'
import { dueDigests, sendDigest } from '../modules/alerts/digest.service'
import { retryFailedDeliveries } from '../modules/alerts/dispatcher.service'

/**
 * Runs each connection's daily sync at the time its manager chose.
 *
 * Rather than registering a cron entry per connection — which would have to be
 * torn down and rebuilt whenever a schedule changes or the process restarts —
 * this asks once a minute which connections are due. The question is answered
 * entirely from stored state, so a restart loses nothing.
 */

/** How many connections one tick will start, so a large tenant cannot stampede. */
const MAX_PER_TICK = 10

/**
 * How many failed messages one tick will send again.
 *
 * Lower than the connections above because a stuck mail service fails slowly:
 * ten sends that each wait for a timeout would hold the tick long enough to
 * miss the syncs behind it.
 */
const MAX_RETRIES_PER_TICK = 5

/**
 * How many project reports one tick will build.
 *
 * Each one reads the week's measurements and, where a model is connected, waits
 * on it for up to a minute. Thirty projects at eight o'clock would hold the
 * tick for half an hour — and the guard below skips every tick that lands while
 * one is running, so that morning's syncs would not happen at all. The
 * remainder is picked up a minute later; a report stays due for the rest of the
 * day.
 */
const MAX_DIGEST_PROJECTS_PER_TICK = 5

/**
 * Starts every connection whose scheduled time has passed today and which has
 * not completed a run for today yet.
 *
 * A run that has already happened — by schedule or by hand — is not repeated,
 * and a missed window is picked up late rather than skipped: a server that was
 * down at 06:00 syncs when it comes back.
 */
export async function tick (fastify: FastifyInstance, now: Date = new Date()): Promise<number> {
  // Reports first: they read what previous syncs stored, and a sync starting
  // now would not change what this week's figures are.
  await sendDueDigests(fastify, now)

  // Then anything that was written but never reached anybody. It sends what is
  // already stored, so it costs one send and reads nothing.
  try {
    await retryFailedDeliveries(fastify, now, MAX_RETRIES_PER_TICK)
  } catch (err) {
    fastify.log.error({ err }, 'failed messages could not be tried again')
  }

  const timeZone = fastify.config.TIMEZONE
  const today = localDateKey(now, timeZone)
  const local = localTime(now, timeZone)
  const minutesNow = local.hour * 60 + local.minute

  const candidates = await fastify.models.Integration
    .find({
      'schedule.enabled': true,
      status: { $ne: 'disabled' },
      'schedule.lastRunLocalDate': { $ne: today }
    })
    // Longest waiting first. Without an order the database returns whichever
    // rows it finds first, and with more connections due than one tick will
    // start, the same ones win every minute — a connection at the back can go
    // the whole day without being looked at. A connection that has never run
    // has no timestamp, and sorts ahead of everything.
    .sort({ 'schedule.lastRunAt': 1 })
    .limit(MAX_PER_TICK * 5)

  const archived = await archivedProjects(fastify, candidates)

  let started = 0

  for (const integration of candidates) {
    if (started >= MAX_PER_TICK) break

    // Nobody is watching an archived project, so nothing is fetched for it:
    // the requests would land on a customer's system every day for a project
    // that is finished, and they would take places in this tick from projects
    // that are not.
    //
    // The connection's own schedule is left as it is. Switching it off would
    // be a change to somebody's configuration, and bringing the project back
    // would then have to guess at putting it back.
    if (archived.has(integration.projectId.toHexString())) continue

    const { schedule } = integration
    if (minutesNow < schedule.hourLocal * 60 + schedule.minuteLocal) continue
    if (schedule.nextAttemptAt && schedule.nextAttemptAt > now) continue

    started++

    try {
      const result = await runSync(
        fastify,
        integration.orgId.toHexString(),
        integration._id.toHexString(),
        'scheduled'
      )

      await recordOutcome(fastify, integration._id, today, now, schedule, result)
    } catch (err) {
      // A conflict means another run holds the claim; anything else is logged
      // and retried like a failure.
      fastify.log.warn(
        { err, integrationId: integration._id.toHexString() },
        'scheduled sync could not start'
      )
    }
  }

  return started
}

/**
 * Which of these connections belong to a project that has been archived.
 *
 * Asked once for the whole tick rather than once per connection, and only for
 * the handful this tick is considering.
 */
async function archivedProjects (
  fastify: FastifyInstance,
  candidates: { projectId: Types.ObjectId }[]
): Promise<Set<string>> {
  if (candidates.length === 0) return new Set()

  const projects = await fastify.models.Project.find(
    { _id: { $in: candidates.map((candidate) => candidate.projectId) }, archived: true },
    { _id: 1 }
  )

  return new Set(projects.map((project) => project._id.toHexString()))
}

async function recordOutcome (
  fastify: FastifyInstance,
  integrationId: object,
  today: string,
  now: Date,
  schedule: { attemptsToday: number; attemptsLocalDate?: string },
  result: { status: string; retryable: boolean }
) {
  const succeeded = result.status !== 'failed'

  // A count from a day that is over says nothing about this one, however the
  // day ended: a connection that failed its way through yesterday starts
  // today with its budget whole.
  const spent = schedule.attemptsLocalDate === today ? schedule.attemptsToday : 0
  const attempts = spent + 1

  if (succeeded) {
    await fastify.models.Integration.updateOne(
      { _id: integrationId },
      {
        $set: { 'schedule.lastRunLocalDate': today, 'schedule.lastRunAt': now, 'schedule.attemptsToday': 0 },
        $unset: { 'schedule.nextAttemptAt': '', 'schedule.attemptsLocalDate': '' }
      }
    )
    return
  }

  const canRetry = result.retryable && attempts < MAX_ATTEMPTS

  if (canRetry) {
    await fastify.models.Integration.updateOne(
      { _id: integrationId },
      {
        $set: {
          'schedule.attemptsToday': attempts,
          'schedule.attemptsLocalDate': today,
          'schedule.nextAttemptAt': new Date(now.getTime() + retryDelayMs(attempts)!)
        }
      }
    )
    return
  }

  // Either the failure will repeat identically — wrong credentials, a bad
  // configuration — or the attempts are used up. Stop for the day and leave the
  // connection marked as failing.
  //
  // The count stays, so the Integrations view still shows how many times this
  // was tried, and the date stays with it so tomorrow knows the count is not
  // its own.
  await fastify.models.Integration.updateOne(
    { _id: integrationId },
    {
      $set: {
        'schedule.lastRunLocalDate': today,
        'schedule.lastRunAt': now,
        'schedule.attemptsToday': attempts,
        'schedule.attemptsLocalDate': today
      },
      $unset: { 'schedule.nextAttemptAt': '' }
    }
  )
}

/**
 * Sends the reports whose hour has come.
 *
 * A failure here is logged rather than raised: the scheduler's other work —
 * collecting from the source systems — must not stop because a message could
 * not go out.
 */
async function sendDueDigests (fastify: FastifyInstance, now: Date): Promise<void> {
  try {
    let budget = MAX_DIGEST_PROJECTS_PER_TICK

    for (const rule of await dueDigests(fastify, now)) {
      if (budget <= 0) break

      const outcome = await sendDigest(fastify, rule, now, budget)
      budget -= outcome.worked
    }
  } catch (err) {
    fastify.log.error({ err }, 'weekly reports could not be sent')
  }
}

/**
 * The callback the timer fires, with the guard that keeps two of them from
 * running at once.
 *
 * Exported so the guard can be tested: a tick that outlasts its minute is
 * exactly the case that is hard to reproduce and expensive to get wrong.
 */
export function makeTicker (fastify: FastifyInstance): () => void {
  // Syncs hold a claim of their own, but sending the reports does not — two
  // overlapping ticks could ask the model for the same week's summary twice
  // before either had recorded a delivery.
  let running = false

  return () => {
    if (running) {
      fastify.log.warn('the previous scheduler tick is still running; skipping this minute')
      return
    }

    running = true
    tick(fastify)
      .catch((err) => fastify.log.error({ err }, 'scheduler tick failed'))
      .finally(() => { running = false })
  }
}

export default fp(async (fastify) => {
  if (!fastify.config.SCHEDULER_ENABLED) {
    fastify.log.info('scheduler disabled')
    return
  }

  const timer = setInterval(makeTicker(fastify), 60_000)

  // Do not hold the process open on shutdown.
  timer.unref()

  fastify.addHook('onClose', async () => clearInterval(timer))
}, { name: 'scheduler', dependencies: ['models', 'config'] })
