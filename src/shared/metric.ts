/**
 * What a metric is, wherever it is defined: in the core's catalogue or in a
 * provider's.
 *
 * A metric is either a **level** — how things stand at the moment it was
 * measured — or a **flow** — what happened during the period. Confusing the two
 * is how "3 approvals" ends up being compared against "12 items waiting".
 */
import { Language, Translated } from './language'
import { MetricHealthRule } from './health'

export type MetricKind = 'level' | 'flow'

export type MetricUnit = 'count' | 'ratio' | 'hours'

/**
 * Whether a rise in this number is good news, bad news, or neither.
 *
 * A change on its own says nothing: `tasks_done` going from five to nine
 * and `tasks_overdue` doing the same are both "up by four", and this is
 * the only thing that tells them apart. `neutral` is for numbers whose
 * movement carries no verdict — a plan that grew may have been broken down
 * more finely, and elapsed time only ever goes one way.
 *
 * Read by the trend detector, to decide whether a week-on-week move is worth
 * reporting as a problem or as progress. Health thresholds do not use it: a
 * rule carries its own `op`, so which side of a threshold is bad is the rule's
 * statement rather than the metric's.
 */
export type MetricDirection = 'up_is_good' | 'down_is_good' | 'neutral'

export interface MetricDefinition {
  kind: MetricKind;
  unit: MetricUnit;
  direction: MetricDirection;
  description: string;
  /**
   * Its name on the weekly report, where the figure gets a block of its own.
   * Left out, the metric is measured and kept but not reported: the report is
   * the few numbers a reader is asked to hold, not everything there is.
   */
  report?: Translated;
  /**
   * How its week-on-week movement is reported: the sentence that states it and
   * the one that says what it means. Left out, the movement is not watched — and
   * the figure, if reported, carries no arrow. A number that climbs by itself,
   * like how long the oldest wait has lasted, would otherwise say the same thing
   * every week.
   */
  trend?: { title: TrendTitle; meaning: TrendMeaning };
  /**
   * When this metric means the project is in trouble, and the sentence that
   * says so. Left out, the metric is measured but carries no verdict.
   *
   * The thresholds here are where a project starts: they are copied onto it
   * when it is created and edited there afterwards, so what a project is
   * actually judged by is on the project, not in this file.
   */
  health?: MetricHealthRule;
}

/**
 * How a week-on-week move is worded: the whole sentence, as a health rule
 * writes its own.
 *
 * No one frame fits every metric, and Mongolian suffixes agree with the words
 * around them. The figures arrive already written in the metric's unit, so the
 * sentence chooses words and the catalogue keeps units.
 */
export type TrendTitle = Record<Language, (from: string, to: string, rising: boolean) => string>

/**
 * What a move means, in words the title has not used: the figures are already
 * there, so this says what the reader should take from them. A cause the data
 * cannot confirm is said as a possibility.
 */
export type TrendMeaning = Record<Language, (rising: boolean) => string>

/** A watched metric and its wording, read off the catalogue. */
export interface TrendMetric<K extends string = string> {
  key: K;
  title: TrendTitle;
  meaning: TrendMeaning;
}
