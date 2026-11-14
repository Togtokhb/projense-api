/**
 * Day boundaries in the organisation's own time zone.
 *
 * The provider reports dates without a zone (`2026-08-20`), and "overdue" or
 * "today's activity" mean what they mean locally: computing them in UTC would
 * move the boundary by hours and make items look overdue in the morning.
 */
export interface DayBounds {
  /** The instant local midnight occurs. */
  start: Date;
  /** The instant the next local midnight occurs. */
  end: Date;
  /** `YYYY-MM-DD` in local terms, used as the period's identity. */
  key: string;
}

/** Local wall-clock parts of an instant, in the given zone. */
function partsIn (instant: Date, timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })

  const parts: Record<string, number> = {}
  for (const part of formatter.formatToParts(instant)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }

  // 24 is how this formatter reports local midnight.
  if (parts.hour === 24) parts.hour = 0

  return parts
}

/** How far the zone is ahead of UTC at this instant, in milliseconds. */
function offsetAt (instant: Date, timeZone: string): number {
  const p = partsIn(instant, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000
}

export function dayBounds (instant: Date, timeZone: string): DayBounds {
  const p = partsIn(instant, timeZone)
  const key = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`

  // Local midnight expressed as UTC, then shifted back by the zone's offset.
  const midnightAsUtc = Date.UTC(p.year, p.month - 1, p.day)
  const start = new Date(midnightAsUtc - offsetAt(instant, timeZone))
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000)

  return { start, end, key }
}

/** The local date of an instant, as `YYYY-MM-DD`. */
export function localDateKey (instant: Date, timeZone: string): string {
  return dayBounds(instant, timeZone).key
}

const DAY_MS = 24 * 60 * 60 * 1000

/** A local week, Monday to Sunday. */
export interface WeekBounds {
  /** Monday's local midnight. */
  start: Date;
  /** The following Monday's local midnight. */
  end: Date;
  /** Monday and Sunday as `YYYY-MM-DD`. */
  firstDay: string;
  lastDay: string;
}

/**
 * The week an instant falls in. Days are stepped from local noon, so a
 * daylight-saving change cannot land a step on the wrong date.
 */
export function weekBounds (instant: Date, timeZone: string): WeekBounds {
  const today = dayBounds(instant, timeZone)
  const [year, month, day] = today.key.split('-').map(Number)
  const sinceMonday = (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7

  const monday = dayBounds(new Date(today.start.getTime() - sinceMonday * DAY_MS + DAY_MS / 2), timeZone)
  const nextMonday = dayBounds(new Date(monday.start.getTime() + 7 * DAY_MS + DAY_MS / 2), timeZone)
  const sunday = dayBounds(new Date(nextMonday.start.getTime() - DAY_MS / 2), timeZone)

  return { start: monday.start, end: nextMonday.start, firstDay: monday.key, lastDay: sunday.key }
}

/**
 * Which week a report is about, named either way round.
 *
 * `weekOf` is a day of the week itself; `weeksAgo` counts back from the week
 * in progress, so 1 — the default — is the last complete one. Naming a date
 * wins, because it is already an answer rather than a question.
 *
 * The only place a week is counted. A caller that worked one out for itself
 * would be a second opinion on where Monday falls, and the two would differ
 * across a month end or a change of clocks.
 */
export interface ReportWeekQuery {
  /** Any day of the week to report on, `YYYY-MM-DD`. */
  weekOf?: string;
  /** 0 is the week in progress, 1 the last complete one. Default 1. */
  weeksAgo?: number;
}

/**
 * The two weeks a weekly report covers: the one it reports on, Monday to
 * Sunday, and the week after it, which it plans for.
 */
export function reportWeeks (
  now: Date,
  timeZone: string,
  query: ReportWeekQuery = {}
): { reporting: WeekBounds; plan: WeekBounds } {
  const weeksAgo = query.weeksAgo ?? 1
  const current = weekBounds(now, timeZone)

  const reporting = query.weekOf
    ? weekBounds(instantOnDate(query.weekOf, timeZone), timeZone)
    // Stepped from local noon of the target week, so a change of clocks
    // cannot land the step on the wrong date.
    : weekBounds(new Date(current.start.getTime() - weeksAgo * 7 * DAY_MS + DAY_MS / 2), timeZone)

  const plan = weekBounds(new Date(reporting.end.getTime() + DAY_MS / 2), timeZone)

  return { reporting, plan }
}

/** An instant on the given local date, `YYYY-MM-DD`. */
export function instantOnDate (date: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  const noonUtc = Date.UTC(year, month - 1, day, 12)

  // Noon UTC is the same date almost everywhere; the zones it is not are
  // within twelve hours of it.
  for (const shift of [0, -DAY_MS / 2, DAY_MS / 2]) {
    const candidate = new Date(noonUtc + shift)
    if (localDateKey(candidate, timeZone) === date) return candidate
  }

  return new Date(noonUtc)
}

/** Local hour and minute of an instant, for schedule comparisons. */
export function localTime (instant: Date, timeZone: string): { hour: number; minute: number } {
  const p = partsIn(instant, timeZone)
  return { hour: p.hour, minute: p.minute }
}
