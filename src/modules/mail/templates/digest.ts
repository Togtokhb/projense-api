import { HealthStatus } from '../../../shared/health'
import { HEALTH_LABELS } from './health-labels'
import { scheduleGap } from '../../../shared/health'
import { signalSentence } from '../../health/health-rules'
import { escapeHtml, layout } from './layout'
import { Language } from '../../../shared/language'
import { MetricDirection, MetricUnit } from '../../../shared/metric'

export interface DigestInsight {
  severity: string;
  title: string;
  body: string;
}

/**
 * A week with no figures in it, because none arrived.
 *
 * Its own shape rather than an empty `DigestData`: there is no verdict, no
 * table and no summary to render, and the one thing worth saying is why.
 */
export interface StalledDigest {
  projectName: string;
  projectId: string;
  language: Language;
  appUrl: string;
  /** The local date the source was last read, or null if it never has been. */
  lastSyncOn: string | null;
  /** Whole days since then; null alongside a null date. */
  days: number | null;
}

/** One task as a list names it; each list reads the fields it shows. */
export interface DigestTask {
  key: string | null;
  title: string;
  /** The local day it was finished, `YYYY-MM-DD`. */
  completedOn?: string;
  daysOverdue?: number;
  /** Why it has not moved, in the provider's own words, and for how many days. */
  note?: { label: string; days?: number };
  startDate?: string | null;
  dueDate?: string | null;
}

/** `total` is every task the list stands for; `items` the few it names. */
export interface DigestTaskList {
  total: number;
  items: DigestTask[];
}

export interface DigestData {
  projectName: string;
  projectId: string;
  language: Language;
  appUrl: string;
  periodLabel: string;
  health: HealthStatus;
  /** Why the verdict is what it is, worst first. Empty when nothing fired. */
  signals: { signal: string; severity: 'at_risk' | 'critical'; value: number }[];
  stale: boolean;
  /** True when the numbers describe a state that may have moved on. */
  metrics: {
    progressRatio?: number;
    expectedProgressRatio?: number;
    /** The figures the report shows, already labelled, in the order they appear. */
    rows?: { key: string; label: string; value: number; unit: MetricUnit }[];
  };
  /** Keyed, so a movement reaches the figure it belongs to rather than a label. */
  changes: { key: string; from: number; to: number; direction: MetricDirection }[];
  insights: DigestInsight[];
  /** The work behind the figures, by name. Absent where no task is tracked. */
  tasks?: { completed: DigestTaskList; overdue: DigestTaskList; planned: DigestTaskList };
  summary?: { headline: string; text: string };
}

/** The two percentages the schedule sentence is worded from. */
function gap (data: DigestData) {
  return {
    progress: data.metrics.progressRatio,
    expected: data.metrics.expectedProgressRatio
  }
}

const TEXT = {
  mn: {
    subject: (name: string) => `${name} — Долоо хоногийн тайлан`,
    progress: 'Явц',
    metrics: 'Гол үзүүлэлт',
    staleWarning: 'Анхаар: эх системээс дата удаан ирээгүй тул дээрхи тоонууд хуучирсан байж болно.',
    openLead: 'Төслийн дэлгэрэнгүй мэдээлэлтэй танилцах бол',
    openLink: 'энд дарна',
    openTail: ' уу.',
    findings: 'Анхаарах зүйл',
    completed: 'Өнгөрсөн долоо хоногт дууссан',
    completedNone: 'Хаагдсан ажил алга.',
    overdue: 'Хугацаа хэтэрсэн',
    overdueNone: 'Хугацаа хэтэрсэн ажил алга.',
    planned: 'Энэ долоо хоногт төлөвлөсөн',
    plannedNone: 'Төлөвлөсөн ажил алга.',
    overdueBy: (days: number) => `${days} хоног`,
    waiting: (label: string, days?: number) => days === undefined ? `(${label})` : `(${days} хоног ${label})`,
    moreTasks: (count: number) => `бусад ${count} ажил`,
    summary: 'Товч дүгнэлт',
    hours: 'ц',
    days: 'хоног',
    scheduleBehind: (percent: string) => `Хуваариасаа ${percent}-аар хоцорсон`,
    scheduleAhead: (percent: string) => `Хуваариасаа ${percent}-аар түрүүлсэн`,
    scheduleLevel: 'Хуваарийн дагуу',
    expectedShare: (percent: string) => `${percent} байх ёстой`,
    stalledSubject: (name: string) => `${name} — Өгөгдөл ирэхгүй байна`,
    stalledLead: 'Энэ долоо хоногийн тайлан гаргах өгөгдөл алга.',
    stalledSince: (on: string, days: number) =>
      `Эх системээс өгөгдөл сүүлд ${on}-нд татагдсан — ${days} хоногийн өмнө.`,
    stalledNever: 'Эх системээс нэг ч удаа өгөгдөл татагдаагүй байна.',
    stalledLead2: 'Холболтыг шалгах бол',
    stalledLink: 'энд дарна',
    stalledTail: ' уу.'
  },
  en: {
    subject: (name: string) => `${name} — Weekly report`,
    progress: 'Progress',
    metrics: 'Key numbers',
    staleWarning: 'Note: the source has not been read recently, so these numbers may be out of date.',
    openLead: 'For the full picture,',
    openLink: 'open the project',
    openTail: '.',
    findings: 'Worth attention',
    completed: 'Finished last week',
    completedNone: 'Nothing was finished.',
    overdue: 'Overdue',
    overdueNone: 'Nothing is overdue.',
    planned: 'Planned this week',
    plannedNone: 'Nothing is planned.',
    overdueBy: (days: number) => days === 1 ? '1 day' : `${days} days`,
    waiting: (label: string, days?: number) =>
      days === undefined ? `(${label})` : `(${label}, ${days === 1 ? '1 day' : `${days} days`})`,
    moreTasks: (count: number) => `and ${count} more`,
    summary: 'In short',
    hours: 'h',
    days: 'days',
    scheduleBehind: (percent: string) => `${percent} behind the plan`,
    scheduleAhead: (percent: string) => `${percent} ahead of the plan`,
    scheduleLevel: 'On plan',
    expectedShare: (percent: string) => `${percent} expected`,
    stalledSubject: (name: string) => `${name} — No data is arriving`,
    stalledLead: 'There is nothing to report this week: no figures arrived.',
    stalledSince: (on: string, days: number) =>
      `The source was last read on ${on}, ${days} days ago.`,
    stalledNever: 'The source has never been read.',
    stalledLead2: 'To check the connection,',
    stalledLink: 'open it',
    stalledTail: '.'
  }
}

export function metricRow (label: string, value: string, note?: string): string {
  return `<tr>
  <td style="padding:6px 0;color:#6b7280;font-size:13px;">${escapeHtml(label)}</td>
  <td style="padding:6px 0;text-align:right;font-weight:600;">${escapeHtml(value)}${
    note ? `<span style="font-weight:400;color:#6b7280;font-size:12px;"> ${escapeHtml(note)}</span>` : ''
  }</td>
</tr>`
}

export function section (title: string, inner: string): string {
  return `<div style="margin-top:20px;">
  <div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e4e6ea;padding-bottom:6px;">${escapeHtml(title)}</div>
  ${inner}
</div>`
}

/** A stored date as a reader meets it in a list: month and day. */
function shortDate (key: string): string {
  return `${key.slice(5, 7)}/${key.slice(8, 10)}`
}

interface TaskSection {
  title: string;
  none: string;
  list: DigestTaskList;
  /** What a row says beside the task's name, and whether it is a warning. */
  note: (task: DigestTask) => { text: string; warn: boolean };
}

/** The three lists in the order a reader asks: what got done, what is late, what is next. */
function taskLists (data: DigestData, t: typeof TEXT['mn']): TaskSection[] {
  const tasks = data.tasks
  // A project with no work tracked would otherwise get three sections saying so.
  if (!tasks || tasks.completed.total + tasks.overdue.total + tasks.planned.total === 0) return []

  const dates = (...keys: (string | null | undefined)[]) =>
    keys.filter((key): key is string => Boolean(key)).map(shortDate).join(' – ')

  return [
    {
      title: t.completed,
      none: t.completedNone,
      list: tasks.completed,
      note: (task) => ({ text: dates(task.completedOn), warn: false })
    },
    {
      title: t.overdue,
      none: t.overdueNone,
      list: tasks.overdue,
      note: (task) => ({
        text: [
          task.daysOverdue === undefined ? '' : t.overdueBy(task.daysOverdue),
          task.note ? t.waiting(task.note.label, task.note.days) : ''
        ].filter(Boolean).join(' '),
        warn: true
      })
    },
    {
      title: t.planned,
      none: t.plannedNone,
      list: tasks.planned,
      note: (task) => ({ text: dates(task.startDate, task.dueDate), warn: false })
    }
  ]
}

function taskSectionHtml ({ title, none, list, note: noteOf }: TaskSection, t: typeof TEXT['mn']): string {
  const muted = 'margin-top:8px;font-size:13px;color:#9aa0a6;'
  if (list.total === 0) return section(title, `<div style="${muted}">${escapeHtml(none)}</div>`)

  const rows = list.items.map((task) => {
    const note = noteOf(task)
    return `<tr>
    <td width="52" valign="top" style="width:52px;padding:6px 0;border-bottom:1px solid #f0f1f3;font-size:12px;color:#9aa0a6;">${escapeHtml(task.key ?? '')}</td>
    <td valign="top" style="padding:6px 8px 6px 0;border-bottom:1px solid #f0f1f3;">${escapeHtml(task.title)}</td>
    <td valign="top" align="right" style="padding:6px 0;border-bottom:1px solid #f0f1f3;font-size:13px;white-space:nowrap;color:${note.warn ? '#dc2626' : '#6b7280'};">${escapeHtml(note.text)}</td>
  </tr>`
  }).join('\n')

  const rest = list.total - list.items.length
  return section(
    `${title} · ${list.total}`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:4px;">${rows}</table>${
      rest > 0 ? `<div style="${muted}">${escapeHtml(t.moreTasks(rest))}</div>` : ''
    }`
  )
}

const DOT: Record<string, string> = {
  healthy: '#16a34a',
  at_risk: '#d97706',
  critical: '#dc2626',
  unknown: '#9aa0a6'
}

function percent (value?: number): string | undefined {
  return value === undefined ? undefined : `${Math.round(value * 100)}%`
}

/**
 * A figure as its unit is read: a share as a percentage, a duration in hours.
 * Past two days the hours stop meaning anything to a reader, so they are said
 * in days instead.
 */
function formatted (row: { value: number; unit: MetricUnit }, hours: string, days: string): string {
  if (row.unit === 'ratio') return percent(row.value)!
  if (row.unit !== 'hours') return String(Math.round(row.value))

  const whole = Math.round(row.value)
  return whole >= 48 ? `${Math.floor(whole / 24)} ${days}` : `${whole}${hours}`
}

export function digestSubject (data: DigestData): string {
  return TEXT[data.language].subject(data.projectName)
}

/**
 * How far along against how far along it should be, as one track.
 *
 * The fill is the work done and the dark rule is where the plan says it should
 * stand; the gap between them is the message. Drawn as table cells because
 * that is the only shape every mail client agrees on.
 */
function bar (progress: number, expected?: number): string {
  const done = Math.min(Math.max(Math.round(progress * 100), 0), 100)

  if (expected === undefined) {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;border-collapse:collapse;">
    <tr style="height:8px;">
      <td width="${done}%" style="width:${done}%;height:8px;background:#6b7280;font-size:0;line-height:0;">&nbsp;</td>
      <td style="height:8px;background:#e9ebee;font-size:0;line-height:0;">&nbsp;</td>
    </tr>
  </table>`
  }

  const mark = Math.min(Math.max(Math.round(expected * 100), 0), 100)
  const before = Math.min(done, mark)
  const between = Math.abs(mark - done)
  // Behind plan the fill stops short of the rule; ahead of it the fill runs
  // past, and the stretch between them is drawn in the colour it belongs to.
  const ahead = done > mark

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;border-collapse:collapse;">
    <tr style="height:8px;">
      <td width="${before}%" style="width:${before}%;height:8px;background:#6b7280;font-size:0;line-height:0;">&nbsp;</td>
      <td width="${between}%" style="width:${between}%;height:8px;background:${ahead ? '#6b7280' : '#e9ebee'};font-size:0;line-height:0;">&nbsp;</td>
      <td width="3" style="width:3px;height:8px;background:#1a1d21;font-size:0;line-height:0;">&nbsp;</td>
      <td style="height:8px;background:#e9ebee;font-size:0;line-height:0;">&nbsp;</td>
    </tr>
  </table>`
}

/**
 * The same sentence the project screen puts under its own bar, from the same
 * rounding the verdict is worded with: two percentages rounded apart disagree
 * about the gap between them roughly one day in four.
 */
function scheduleCaption (data: DigestData, t: typeof TEXT['mn']): string {
  const context = gap(data)
  if (context.progress === undefined || context.expected === undefined) return ''

  const points = scheduleGap(context.progress - context.expected, context)
  if (points === 0) return t.scheduleLevel

  return context.progress < context.expected
    ? t.scheduleBehind(`${points}%`)
    : t.scheduleAhead(`${points}%`)
}

/**
 * How many figures stand side by side: rows kept even rather than filled to
 * the brim, and never more than three. Four across is unreadable on a phone,
 * where no media query survives to stack them.
 */
function columns (count: number): number {
  if (count <= 3) return count
  return count === 4 ? 2 : 3
}

/** A figure, its movement and what it counts, sized to be read first. */
function tile (
  label: string,
  value: string,
  delta: string,
  colour: string,
  width: string,
  last: boolean,
  below: boolean
): string {
  return `<td width="${width}" valign="top" style="width:${width};${last ? '' : 'padding-right:8px;'}${below ? 'padding-top:8px;' : ''}">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f8f9;border:1px solid #e9ebee;border-radius:6px;">
        <tr><td style="padding:12px;">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            <td style="font-size:22px;font-weight:700;color:#1a1d21;line-height:1.1;">${escapeHtml(value)}</td>
            ${delta ? `<td style="padding-left:6px;font-size:12px;font-weight:600;color:${colour};">${delta}</td>` : ''}
          </tr></table>
          <div style="margin-top:5px;font-size:12px;line-height:1.35;color:#6b7280;">${escapeHtml(label)}</div>
        </td></tr>
      </table>
    </td>`
}

/**
 * The weekly report.
 *
 * Ordered the way a reader needs it: where the project stands, what moved, and
 * what to do about it. The numbers come with their direction rather than alone,
 * because "18 hours" says nothing without last week's figure beside it.
 */
export function digestHtml (data: DigestData): string {
  const t = TEXT[data.language]
  const caption = scheduleCaption(data, t)

  const figures = (data.metrics.rows ?? []).map((row) => ({
    key: row.key,
    label: row.label,
    text: formatted(row, t.hours, t.days)
  }))

  const tiles = figures.length > 0
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;">
    ${grid(data, figures)}
  </table>`
    : ''

  // The report is read away from the product, where nobody can check how old
  // the numbers are. Every figure above is one of them.
  const staleWarning = data.stale
    ? `<div style="margin-top:16px;padding:10px 12px;background:#fff7ed;border:1px solid #fed7aa;border-radius:6px;color:#9a3412;font-size:13px;">${escapeHtml(t.staleWarning)}</div>`
    : ''

  const insights =
    data.insights.length > 0
      ? section(
        t.findings,
        data.insights
          .map(
            (insight) => `
  <div style="margin-top:12px;padding-left:11px;border-left:3px solid ${
    insight.severity === 'high' ? '#dc2626' : insight.severity === 'positive' ? '#16a34a' : '#d97706'
  };">
    <div style="font-weight:600;line-height:1.45;">${escapeHtml(insight.title)}</div>
    <div style="color:#6b7280;margin-top:3px;font-size:13px;">${escapeHtml(insight.body)}</div>
  </div>`
          )
          .join('\n')
      )
      : ''

  const tasks = taskLists(data, t)
    .map((list) => taskSectionHtml(list, t))
    .join('\n')

  const summary = data.summary
    ? `<div style="margin-top:20px;font-size:14px;line-height:1.65;color:#4b5563;">${escapeHtml(data.summary.text)}</div>`
    : ''

  // The verdict carries its reasons, except the one the track above already
  // makes: said twice, three lines apart, in different words.
  const reasons = data.signals
    .filter((signal) => signal.signal !== 'schedule')
    .map((signal) => `<div>${escapeHtml(signalSentence(data.language, signal.signal, signal.value, gap(data)))}</div>`)
    .join('')

  const body = `
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td width="10" style="width:10px;"><div style="width:10px;height:10px;border-radius:5px;background:${DOT[data.health]};font-size:0;line-height:0;">&nbsp;</div></td>
    <td style="padding-left:8px;font-size:16px;font-weight:700;letter-spacing:.02em;">${escapeHtml(
      HEALTH_LABELS[data.language][data.health]
    ).toUpperCase()}</td>
  </tr></table>
  ${reasons ? `<div style="margin-top:8px;font-size:13px;line-height:1.7;color:#6b7280;">${reasons}</div>` : ''}
  ${data.metrics.progressRatio === undefined
? ''
: `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;">
    <tr>
      <td style="font-size:13px;color:#6b7280;">${escapeHtml(t.progress)}</td>
      <td align="right" style="font-size:16px;font-weight:700;">${percent(data.metrics.progressRatio)}</td>
    </tr>
  </table>
  ${bar(data.metrics.progressRatio, data.metrics.expectedProgressRatio)}
  ${caption || data.metrics.expectedProgressRatio !== undefined
? `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:7px;font-size:12px;color:#9aa0a6;">
    <tr>
      <td>${escapeHtml(caption)}</td>
      <td align="right">${escapeHtml(
        data.metrics.expectedProgressRatio === undefined
          ? ''
          : t.expectedShare(percent(data.metrics.expectedProgressRatio)!)
      )}</td>
    </tr>
  </table>`
: ''}`}
  ${summary}
  ${tiles}
  ${staleWarning}
  ${insights}
  ${tasks}
  <div style="margin-top:24px;font-size:13px;line-height:1.6;color:#6b7280;">${escapeHtml(
    t.openLead
  )} <a href="${escapeHtml(`${data.appUrl}/projects/${data.projectId}`)}" style="color:#1a1d21;">${escapeHtml(
    t.openLink
  )}</a>${escapeHtml(t.openTail)}</div>`

  return layout(
    { title: data.projectName, subtitle: data.periodLabel, language: data.language, appUrl: data.appUrl },
    body
  )
}

/**
 * The figures laid out in rows.
 *
 * A short last row keeps its columns, padded with empty cells: without them a
 * client stretches what is there and the rows stop lining up.
 */
function grid (data: DigestData, figures: { key: string; label: string; text: string }[]): string {
  const across = columns(figures.length)
  const width = `${(100 / across).toFixed(2)}%`
  const rows: string[] = []

  for (let start = 0; start < figures.length; start += across) {
    const slice = figures.slice(start, start + across)
    const cells = slice.map((figure, index) => {
      const move = movement(data, figure.key)
      return tile(figure.label, figure.text, move.text, move.colour, width, index === across - 1, start > 0)
    })

    while (cells.length < across) cells.push(`<td width="${width}" style="width:${width};"></td>`)
    rows.push(`<tr>${cells.join('')}</tr>`)
  }

  return rows.join('\n    ')
}

/** Which way a figure moved this week, in the colour that says what that means. */
function movement (data: DigestData, key: string): { text: string; colour: string } {
  const change = data.changes.find((one) => one.key === key)
  if (change === undefined || change.to === change.from) return { text: '', colour: '' }

  const rose = change.to > change.from
  const good = change.direction === 'neutral'
    ? undefined
    : (change.direction === 'up_is_good') === rose

  return {
    text: `${rose ? '&#9650;' : '&#9660;'}${Math.abs(change.to - change.from)}`,
    colour: good === undefined ? '#6b7280' : good ? '#16a34a' : '#dc2626'
  }
}

/** The same track in the characters a plain-text client can draw. */
function textBar (progress: number, expected?: number): string {
  const width = 24
  const done = Math.min(Math.max(Math.round(progress * width), 0), width)
  const bar = '\u2588'.repeat(done) + '\u2591'.repeat(width - done)

  if (expected === undefined) return `  ${bar}`

  const mark = Math.min(Math.max(Math.round(expected * width), 0), width)
  return `  ${bar}\n  ${' '.repeat(mark)}\u2191`
}

/** The same report as plain text; some clients show nothing else. */
export function digestText (data: DigestData): string {
  const t = TEXT[data.language]
  const caption = scheduleCaption(data, t)

  const lines: string[] = [
    `${data.projectName} — ${data.periodLabel}`,
    '',
    HEALTH_LABELS[data.language][data.health].toUpperCase(),
    ...data.signals
      .filter((signal) => signal.signal !== 'schedule')
      .map((signal) => `  · ${signalSentence(data.language, signal.signal, signal.value, gap(data))}`)
  ]

  if (data.metrics.progressRatio !== undefined) {
    lines.push('', `${t.progress}: ${percent(data.metrics.progressRatio)}`)
    lines.push(textBar(data.metrics.progressRatio, data.metrics.expectedProgressRatio))
    const expected = data.metrics.expectedProgressRatio === undefined
      ? ''
      : t.expectedShare(percent(data.metrics.expectedProgressRatio)!)
    if (caption || expected) lines.push(`  ${[caption, expected].filter(Boolean).join(', ')}`)
  }

  if (data.summary) lines.push('', data.summary.text)

  const figures = (data.metrics.rows ?? []).map((row) => ({
    key: row.key,
    label: row.label,
    text: formatted(row, t.hours, t.days)
  }))

  if (figures.length > 0) {
    lines.push('', t.metrics.toUpperCase())
    for (const figure of figures) {
      const change = data.changes.find((one) => one.key === figure.key)
      const move = change === undefined || change.to === change.from
        ? ''
        : ` (${change.to > change.from ? '+' : '−'}${Math.abs(change.to - change.from)})`
      lines.push(`  ${figure.label}: ${figure.text}${move}`)
    }
  }

  if (data.stale) lines.push('', t.staleWarning)

  if (data.insights.length > 0) {
    lines.push('', t.findings.toUpperCase())
    for (const insight of data.insights) {
      lines.push(`  - ${insight.title}`, `    ${insight.body}`)
    }
  }

  for (const { title, none, list, note } of taskLists(data, t)) {
    lines.push('', (list.total === 0 ? title : `${title} · ${list.total}`).toUpperCase())
    if (list.total === 0) lines.push(`  ${none}`)
    for (const task of list.items) {
      lines.push(`  - ${[task.key, task.title].filter(Boolean).join(' ')} — ${note(task).text}`)
    }
    if (list.total > list.items.length) lines.push(`  ${t.moreTasks(list.total - list.items.length)}`)
  }

  lines.push('', `${t.openLead} ${t.openLink}${t.openTail}`, `${data.appUrl}/projects/${data.projectId}`)

  return lines.join('\n')
}

/** The subject for a week that has no figures in it. */
export function stalledSubject (data: StalledDigest): string {
  return TEXT[data.language].stalledSubject(data.projectName)
}

/**
 * Why there is no report, and nothing else.
 *
 * No verdict and no last-known numbers: the point of this message is that
 * nobody knows the current state, and a figure shown beside that sentence is
 * read as the current state whatever it is labelled.
 */
export function stalledHtml (data: StalledDigest): string {
  const t = TEXT[data.language]
  const since = data.lastSyncOn && data.days !== null
    ? t.stalledSince(data.lastSyncOn, data.days)
    : t.stalledNever

  const body = `<p style="margin:0 0 12px;font-size:15px;line-height:1.6;">${escapeHtml(t.stalledLead)}</p>
  <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">${escapeHtml(since)}</p>
  <div style="font-size:13px;line-height:1.6;color:#6b7280;">${escapeHtml(
    t.stalledLead2
  )} <a href="${escapeHtml(`${data.appUrl}/settings/integrations`)}" style="color:#1a1d21;">${escapeHtml(
    t.stalledLink
  )}</a>${escapeHtml(t.stalledTail)}</div>`

  return layout(
    { title: data.projectName, subtitle: '', language: data.language, appUrl: data.appUrl },
    body
  )
}

/** The same message as plain text; some clients show nothing else. */
export function stalledText (data: StalledDigest): string {
  const t = TEXT[data.language]

  return [
    data.projectName,
    '',
    t.stalledLead,
    data.lastSyncOn && data.days !== null
      ? t.stalledSince(data.lastSyncOn, data.days)
      : t.stalledNever,
    '',
    `${t.stalledLead2} ${t.stalledLink}${t.stalledTail}`,
    `${data.appUrl}/settings/integrations`
  ].join('\n')
}
