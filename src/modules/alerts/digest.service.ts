import { FastifyInstance } from 'fastify'
import { isStale } from '../integrations/freshness'
import { Types } from 'mongoose'
import { WeekBounds, dayBounds, localDateKey, localTime, reportWeeks, weekBounds } from '../../shared/time'
import { REPORT_ROWS, metricDefinition } from '../metrics/metric-catalog'
import { metricsInWindow } from '../metrics/metric-window'
import { generateSummary, saveSummary } from '../ai-summaries/summary.service'
import { TaskRow, TaskView, readTaskView } from '../tasks/task-views'
import { Task } from '../tasks/task.model'
import { TaskNote } from '../../providers/types'
import { AlertMessages, audienceLanguages, dispatch } from './dispatcher.service'
import {
  DigestData,
  DigestTaskList,
  StalledDigest,
  digestHtml,
  digestSubject,
  digestText,
  stalledHtml,
  stalledSubject,
  stalledText
} from '../mail/templates/digest'
import { AlertRule } from './rule.model'
import { LANGUAGES, Language, inLanguage } from '../../shared/language'

/**
 * How long the model gets before the report goes without it.
 *
 * The scheduler wakes every minute and sends the reports before it collects
 * from the source systems, one after another. A model that never answers would
 * therefore stop that day's syncs — and "the numbers have not moved in three
 * days" is a worse failure than "the report had no summary this week".
 */
const SUMMARY_TIMEOUT_MS = 60_000

/** Tasks a list names before it says how many more there are: an email, not a register. */
const TASK_ROWS = 5
const DAY_MS = 24 * 60 * 60 * 1000

/** The window the report covers, and so the window the summary describes. */
const SUMMARY_PERIOD_DAYS = 7

/**
 * Builds and sends the weekly report for the projects a rule covers.
 *
 * It reads what has been stored rather than measuring again: the report then
 * says what the rest of the product says, and a reader who opens the project
 * afterwards sees the same numbers.
 */
export interface DigestOutcome {
  /** Reports actually delivered. */
  sent: number;
  /**
   * Projects whose report was built on this call.
   *
   * The number the caller budgets against: these are the ones that read the
   * measurements and, where a model is connected, waited on it.
   */
  worked: number;
}

export async function sendDigest (
  fastify: FastifyInstance,
  rule: AlertRule,
  at: Date = new Date(),
  budget: number = Number.POSITIVE_INFINITY
): Promise<DigestOutcome> {
  const projects = await fastify.models.Project.find({
    orgId: rule.orgId,
    ...(rule.projectId ? { _id: rule.projectId } : {}),
    // `$ne: true` rather than `false`: a project stored before the flag
    // existed has no such field, and `false` would not match it.
    archived: { $ne: true },
    // A week of a project that has not begun, or finished months ago, is a
    // page of figures nobody asked about. Syncing still runs, so the record
    // is whole whenever it is wanted again.
    status: 'active'
  })

  // The week being reported on: the last complete Monday to Sunday, which is
  // what the rest of the product means by a reporting period. Keying the
  // delivery by its first day rather than by today's date makes the repeat
  // check what it says it is — one report per project per week.
  const { reporting } = reportWeeks(at, fastify.config.TIMEZONE, {})
  const periodKey = reporting.firstDay
  const outcome: DigestOutcome = { sent: 0, worked: 0 }

  for (const project of projects) {
    // What is left of this tick. The rest of the projects are picked up by the
    // next one: a report stays due for the rest of the day, so spreading them
    // over a few minutes costs nothing and keeps the day's syncs on time.
    if (outcome.worked >= budget) break

    // Asked before any work is done, not after. The scheduler offers this rule
    // on every tick from its hour until midnight, and the delivery record
    // would catch the repeat at the very end — after the metrics had been read
    // again and, more to the point, after the model had been paid again.
    const alreadySent = await fastify.models.AlertDelivery.exists({
      orgId: rule.orgId,
      ruleId: rule._id,
      subject: `digest:${project._id.toHexString()}`,
      periodKey
    })
    if (alreadySent) continue

    // Who would read it decides which languages it is written in, and so how
    // many summaries the model is paid for. Nobody at all means nothing is built.
    const audience = await audienceLanguages(fastify, {
      orgId: rule.orgId,
      projectId: project._id,
      trigger: 'digest'
    })
    const languages = LANGUAGES.filter((language) => audience.has(language))
    if (languages.length === 0) continue

    const built = await buildDigest(fastify, project, at, reporting, languages)

    // A project nobody has measured has nothing to report, and a report of
    // empty numbers teaches people to stop opening them. Checked before the
    // model is asked, so an empty project costs nothing.
    if (!built) continue

    outcome.worked++

    // In parallel, so a mixed audience waits on the model for one timeout at
    // most: the scheduler's per-tick budget counts a project as up to a minute.
    const messages: AlertMessages = {}
    await Promise.all(languages.map(async (language) => {
      const digest = built[language]!
      if (digest.kind === 'report') {
        await refreshSummary(fastify, project, at, language)
        digest.data.summary = await latestSummaryFor(fastify, project, language)
        messages[language] = { title: digestSubject(digest.data), body: digestText(digest.data), html: digestHtml(digest.data) }
      } else {
        messages[language] = { title: stalledSubject(digest.data), body: stalledText(digest.data), html: stalledHtml(digest.data) }
      }
    }))

    const result = await dispatch(fastify, {
      orgId: rule.orgId,
      projectId: project._id,
      trigger: 'digest',
      // One report per project per week, whatever else happens that day. The
      // same subject for either message: they fill the same slot, and a week
      // that produced the one must not also produce the other.
      subject: `digest:${project._id.toHexString()}`,
      periodKey,
      messages
    }, at)

    outcome.sent += result.sent
  }

  return outcome
}

/**
 * The latest summary, whether or not it survived the check.
 *
 * This report is read by people who read the opening paragraph and little
 * else, so leaving an unverified summary out leaves them a page of tables.
 * How far a figure can be trusted is answered where somebody can open the
 * project and look.
 */
async function latestSummaryFor (
  fastify: FastifyInstance,
  project: { _id: Types.ObjectId; orgId: Types.ObjectId },
  language: Language
): Promise<DigestData['summary']> {
  const summary = await fastify.models.AiSummary
    .findOne({ orgId: project.orgId, projectId: project._id, language })
    .sort({ generatedAt: -1 })

  return summary ? { headline: summary.headline, text: summary.summary } : undefined
}

/**
 * Writes this week's summary in one language, if the project has a model and
 * does not already have one in that language from today.
 *
 * Nothing here is allowed to stop the report. A project with no model connected
 * is the ordinary case rather than a fault — the rest of Projense works without
 * one — and a model that fails leaves a report that still carries the health
 * verdict, the numbers and the findings, which is what the reader came for.
 */
async function refreshSummary (
  fastify: FastifyInstance,
  project: { _id: Types.ObjectId; orgId: Types.ObjectId; llmId?: Types.ObjectId },
  at: Date,
  language: Language
): Promise<void> {
  if (!project.llmId) return

  const scope = { orgId: project.orgId, projectId: project._id }
  const { start } = dayBounds(at, fastify.config.TIMEZONE)

  // One that was written by hand this morning describes the same day's data,
  // so it would cost money to produce the same answer twice.
  // Any summary from today, verified or not. A second attempt would pay the
  // model again to produce the same answer from the same measurements, and the
  // first one is shown either way now.
  const today = await fastify.models.AiSummary.findOne({
    ...scope,
    language,
    generatedAt: { $gte: start }
  })
  if (today) return

  try {
    const generated = await generateSummary(fastify, {
      ...scope,
      periodDays: SUMMARY_PERIOD_DAYS,
      language,
      signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS)
    })

    await saveSummary(fastify, scope, generated, generated.language, SUMMARY_PERIOD_DAYS)

    if (!generated.validated) {
      // Kept and still sent: latestSummaryFor does not filter on `validated`,
      // so this warning is the only trace that the report carries one.
      fastify.log.warn(
        { projectId: project._id.toHexString(), language },
        'the summary for this report could not be verified against measurements'
      )
    }
  } catch (err) {
    fastify.log.warn(
      { err, projectId: project._id.toHexString(), language },
      'the report will go out without a summary'
    )
  }
}

/**
 * What this week's report turned out to be: the report itself, or the reason
 * there is none.
 */
type BuiltDigest =
  | { kind: 'report'; data: DigestData }
  | { kind: 'stalled'; data: StalledDigest }

/**
 * The week's report in each language asked for. Everything is read once; only
 * the wording differs between them.
 */
async function buildDigest (
  fastify: FastifyInstance,
  project: { _id: Types.ObjectId; orgId: Types.ObjectId; name: string },
  at: Date,
  week: WeekBounds,
  languages: Language[]
): Promise<Partial<Record<Language, BuiltDigest>> | null> {
  const scope = { orgId: project.orgId, projectId: project._id }
  const before = weekBounds(new Date(week.start.getTime() - 43_200_000), fastify.config.TIMEZONE)

  const tasks = (view: TaskView) => readTaskView(fastify.models.Task, scope, {
    view,
    timeZone: fastify.config.TIMEZONE,
    now: at,
    limit: TASK_ROWS,
    // Only where a reader asks why: late work that is waiting on somebody else.
    ...(view === 'overdue' ? { annotate: (found: Task[]) => providerNotes(fastify, scope, found) } : {})
  })

  const [latest, previous, evaluation, insights, integrations, completed, overdue, planned] = await Promise.all([
    metricsInWindow(fastify.models.MetricSnapshot, scope, { from: week.start, to: week.end }),
    metricsInWindow(fastify.models.MetricSnapshot, scope, { from: before.start, to: before.end }),
    // The verdict as the week ended, not as the report is sent: Monday's own
    // figures belong to the week being opened, not the one being closed.
    fastify.models.HealthEvaluation.findOne({ ...scope, periodStart: { $lt: week.end } })
      .sort({ periodStart: -1 }),
    fastify.models.Insight.find({ ...scope, status: 'open' }).sort({ severity: -1 }).limit(5),
    fastify.models.Integration.find(scope).select('status lastSuccessfulSyncAt'),
    tasks('completed'),
    // As the report is written, not as the week ended: which tasks were late
    // then is not kept, only which are late now.
    tasks('overdue'),
    tasks('planned')
  ])

  if (latest.size === 0) {
    // Whether there is anything to say does not depend on the language.
    const quiet: Partial<Record<Language, BuiltDigest>> = {}
    for (const language of languages) {
      const one = stalled(fastify, project, integrations, language, at)
      if (!one) return null
      quiet[language] = one
    }
    return quiet
  }

  const changes: DigestData['changes'] = []
  for (const row of REPORT_ROWS) {
    const definition = metricDefinition(row.key)
    // No wording for its movement means the arrow was not wanted: a figure
    // that climbs by itself would carry the same one every week.
    if (!definition.trend) continue

    const now = latest.get(row.key)
    const before = previous.get(row.key)
    // Without last week's figure a number says nothing about direction, so it
    // is shown on its own rather than with an arrow invented for it.
    if (now === undefined || before === undefined) continue
    if (Math.round(now.value) === Math.round(before.value)) continue

    changes.push({
      key: row.key,
      from: Math.round(before.value),
      to: Math.round(now.value),
      direction: definition.direction
    })
  }

  const report = (language: Language): DigestData => ({
    projectName: project.name,
    projectId: project._id.toHexString(),
    language,
    appUrl: fastify.config.APP_URL,
    periodLabel: periodLabel(week, language),
    health: evaluation?.status ?? 'unknown',
    // Already read for the verdict; the reasons come with it rather than
    // being fetched again or left out of the report that states it.
    signals: (evaluation?.signals ?? []).map((signal) => ({
      signal: signal.signal,
      severity: signal.severity,
      value: signal.value
    })),
    // Asked as the report is written, which is when a reader will act on it.
    stale: isStale(integrations),
    metrics: {
      progressRatio: latest.get('progress_ratio')?.value,
      expectedProgressRatio: latest.get('expected_progress_ratio')?.value,
      rows: REPORT_ROWS.flatMap((row) => {
        const reading = latest.get(row.key)
        return reading === undefined
          ? []
          : [{
              key: row.key,
              label: row.label[language],
              value: reading.value,
              unit: metricDefinition(row.key).unit
            }]
      })
    },
    changes,
    insights: insights.map((insight) => ({
      severity: insight.severity,
      title: inLanguage(insight.title, language),
      body: inLanguage(insight.body, language)
    })),
    tasks: {
      completed: taskList(completed, fastify.config.TIMEZONE, language, at),
      overdue: taskList(overdue, fastify.config.TIMEZONE, language, at),
      planned: taskList(planned, fastify.config.TIMEZONE, language, at)
    },
    // Filled in by the caller, once the model has been given its chance.
    summary: undefined
  })

  const built: Partial<Record<Language, BuiltDigest>> = {}
  for (const language of languages) built[language] = { kind: 'report', data: report(language) }
  return built
}

/**
 * The message that takes the report's place when no figures arrived.
 *
 * A project with nothing connected is passed over in silence, as it always
 * was: there is no source to have gone quiet. A connection somebody switched
 * off is passed over too — it stopped on purpose, and a weekly reminder of a
 * decision already taken is the noise this product exists to avoid. What is
 * left is a connection that should be working and is not.
 */
function stalled (
  fastify: FastifyInstance,
  project: { _id: Types.ObjectId; name: string },
  integrations: { status: string; lastSuccessfulSyncAt?: Date }[],
  language: Language,
  at: Date
): BuiltDigest | null {
  const watched = integrations.filter((integration) => integration.status !== 'disabled')
  if (watched.length === 0) return null

  const timestamps = watched
    .map((integration) => integration.lastSuccessfulSyncAt)
    .filter((timestamp): timestamp is Date => timestamp !== undefined)

  // The oldest, for the same reason the staleness flag takes it: one source
  // nobody is refreshing is enough to leave the week unreported.
  const oldest = timestamps.length === watched.length
    ? new Date(Math.min(...timestamps.map((timestamp) => timestamp.getTime())))
    : undefined

  return {
    kind: 'stalled',
    data: {
      projectName: project.name,
      projectId: project._id.toHexString(),
      language,
      appUrl: fastify.config.APP_URL,
      lastSyncOn: oldest ? localDateKey(oldest, fastify.config.TIMEZONE) : null,
      days: oldest ? Math.floor((at.getTime() - oldest.getTime()) / 86_400_000) : null
    }
  }
}

/**
 * What each task's own provider has to say about it, asked once per connection.
 */
async function providerNotes (
  fastify: FastifyInstance,
  scope: { orgId: Types.ObjectId; projectId: Types.ObjectId },
  tasks: Task[]
): Promise<Map<string, TaskNote>> {
  const notes = new Map<string, TaskNote>()
  if (tasks.length === 0) return notes

  const integrations = await fastify.models.Integration
    .find({ ...scope, _id: { $in: tasks.map((task) => task.integrationId) } })
    .select('provider')

  await Promise.all(integrations.map(async (integration) => {
    const annotate = fastify.providers[integration.provider]?.annotateTasks
    if (!annotate) return

    const own = tasks.filter((task) => task.integrationId.equals(integration._id)).map((task) => task._id)
    try {
      const found = await annotate({ ...scope, integrationId: integration._id }, own)
      for (const [id, note] of found) notes.set(id, note)
    } catch (err) {
      // A note is an extra: the report goes out without it rather than not at all.
      fastify.log.warn({ err, projectId: scope.projectId.toHexString() }, 'the report will go out without task notes')
    }
  }))

  return notes
}

function taskList (
  view: { total: number; items: TaskRow[] },
  timeZone: string,
  language: Language,
  at: Date
): DigestTaskList {
  return {
    total: view.total,
    items: view.items.map((task) => {
      const days = task.note?.since ? Math.floor((at.getTime() - task.note.since.getTime()) / DAY_MS) : 0

      return {
        key: task.key,
        title: task.title,
        completedOn: task.completedAt ? localDateKey(new Date(task.completedAt), timeZone) : undefined,
        daysOverdue: task.daysOverdue,
        startDate: task.startDate,
        dueDate: task.dueDate,
        ...(task.note
          ? { note: { label: task.note.label[language], ...(days >= 1 ? { days } : {}) } }
          : {})
      }
    })
  }
}

function periodLabel (week: WeekBounds, language: Language): string {
  return language === 'mn'
    ? `${week.firstDay} — ${week.lastDay}`
    : `${week.firstDay} to ${week.lastDay}`
}

/**
 * Which digest rules are due now.
 *
 * The day and hour are read in the deployment's zone, and a rule that has
 * already produced its report for the day is skipped by the delivery record
 * rather than by a second piece of bookkeeping here.
 *
 * The day is matched in the database rather than afterwards. This question is
 * asked once a minute for every organization at once, so six days in seven it
 * should return nothing and read nothing to find that out. The hour is left to
 * be compared here: it is a range that differs per rule, and after the day has
 * narrowed the answer there is almost never anything left to compare.
 */
export async function dueDigests (
  fastify: FastifyInstance,
  at: Date = new Date()
): Promise<AlertRule[]> {
  const timeZone = fastify.config.TIMEZONE
  const local = localTime(at, timeZone)
  const dayOfWeek = new Date(`${localDateKey(at, timeZone)}T00:00:00Z`).getUTCDay()

  const rules = await fastify.models.AlertRule.find({
    trigger: 'digest',
    enabled: true,
    'condition.dayOfWeek': dayOfWeek
  })
  const minutesNow = local.hour * 60 + local.minute

  return rules.filter((rule) => {
    const wantedHour = rule.condition?.hourLocal ?? 8
    const wantedMinute = rule.condition?.minuteLocal ?? 0

    // Past the chosen minute, and still true for the rest of the day: a server
    // that was down at eight still sends when it comes back at two. The
    // delivery record is what stops it going twice.
    return minutesNow >= wantedHour * 60 + wantedMinute
  })
}
