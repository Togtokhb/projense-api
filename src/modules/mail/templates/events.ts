import { Language } from '../../../shared/language'
import { HealthStatus } from '../../../shared/health'
import { HEALTH_LABELS } from './health-labels'

/**
 * What the messages a sync produces say.
 *
 * These three answer an event rather than a calendar, and each subject starts
 * with the project rather than with `Projense`: somebody watching several
 * projects needs to know which one this is about before anything else, and the
 * sender's name already says where it came from.
 */
const TEXT = {
  mn: {
    connectionFailed: (project: string) => `${project} — Холболт тасарсан`,
    connectionBody: (connection: string, reason: string) => [
      `Projense нь ${connection} холболтоос уншиж чадсангүй.`,
      reason,
      'Дахин амжилттай болтол энэ төслийн тоонууд өмнөх байдлыг харуулна.'
    ],
    reasonUnknown: 'Шалтгаан тэмдэглэгдээгүй.',

    healthChanged: (project: string, status: HealthStatus) =>
      `${project} — ${HEALTH_LABELS.mn[status]} боллоо`,
    healthBody: (project: string, from: HealthStatus, to: HealthStatus) =>
      `${project} нь ${HEALTH_LABELS.mn[from]} байснаа ${HEALTH_LABELS.mn[to]} боллоо.`,
    noSignal: 'Ямар ч дохио тэмдэглэгдээгүй.',

    insight: (project: string, title: string) => `${project} — ${title}`,
    suggested: (action: string) => `Санал: ${action}`
  },
  en: {
    connectionFailed: (project: string) => `${project} — Connection is failing`,
    connectionBody: (connection: string, reason: string) => [
      `Projense could not read ${connection}.`,
      reason,
      'Until it succeeds, the numbers for this project describe what was true before.'
    ],
    reasonUnknown: 'The reason was not recorded.',

    healthChanged: (project: string, status: HealthStatus) =>
      `${project} — ${HEALTH_LABELS.en[status]}`,
    healthBody: (project: string, from: HealthStatus, to: HealthStatus) =>
      `${project} moved from ${HEALTH_LABELS.en[from].toLowerCase()} to ${HEALTH_LABELS.en[to].toLowerCase()}.`,
    noSignal: 'No signal was recorded.',

    insight: (project: string, title: string) => `${project} — ${title}`,
    suggested: (action: string) => `Suggested: ${action}`
  }
}

export function eventText (language: Language) {
  return TEXT[language]
}
