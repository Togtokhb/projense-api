import { Language } from './language'

/**
 * Health as the whole product speaks of it: the verdicts a project can be in,
 * and the shape of a rule that decides between them. Shared because the core,
 * the providers, the notifications and the interface all use the same words;
 * how a verdict is reached is the health module's business.
 */

/**
 * The verdict a project can be in.
 *
 * A small shared vocabulary rather than something the health module owns:
 * a project caches its latest one, the notifications describe a change in it,
 * the weekly report leads with it, and the interface colours a badge by it.
 * The rules that decide which one applies are the health module's business;
 * the four words themselves are everybody's.
 *
 * `unknown` is first because it is where every project starts. It is not a
 * failure — a project nobody has measured has no verdict, and calling it
 * healthy would be a guess presented as a fact.
 */
export const HEALTH_STATUSES = ['unknown', 'healthy', 'at_risk', 'critical'] as const
export type HealthStatus = typeof HEALTH_STATUSES[number]

/**
 * One reason a project might not be healthy.
 *
 * Rules are data rather than code: thresholds that are reasonable for one
 * organisation are wrong for another — five days waiting for an approval is
 * routine in one place and serious in another — so they are stored per project
 * and can be changed without a release.
 *
 * Here rather than with the health engine because the providers declare rules
 * of their own on the metrics only they have, in the same shape as the core's.
 */
export interface HealthRule<K extends string = string> {
  /** Stable identifier for the reason, used in messages and in history. */
  signal: string;
  metricKey: K;
  /** Whether a value above or below the threshold is the problem. */
  op: '>' | '<';
  atRisk: number;
  critical: number;
  enabled?: boolean;
}

/**
 * The other figures a sentence may need, beyond the one that fired the rule.
 * Absent when the caller has no measurements to hand, so every wording has to
 * read without it.
 */
export interface SignalContext {
  progress?: number;
  expected?: number;
}

/**
 * How far behind, worked out from the two percentages the reader can see
 * rather than from the variance metric.
 *
 * They disagree about one day in four, because each figure is rounded on its
 * own: 0.2029 and 0.3271 are shown as 20% and 33%, which anybody reads as a
 * gap of 13, while the metric says 12.42 and prints 12. Worse, the sentence
 * then moves on its own — 12, 12, 13 across three days while both displayed
 * percentages sit still — and that reads as a project slipping when nothing
 * measurable has changed.
 *
 * The metric itself stays exact: it is what the thresholds are compared
 * against, and rounding it would move the line between at risk and critical.
 */
export function scheduleGap (value: number, { progress, expected }: SignalContext): number {
  if (progress === undefined || expected === undefined) {
    return Math.abs(Math.round(value * 100))
  }

  return Math.abs(Math.round(expected * 100) - Math.round(progress * 100))
}

/**
 * A rule as it is first declared, with the sentence that says what it found.
 *
 * The sentence lives with the rule, in every language the product writes in,
 * so the screen, the weekly report and the message announcing a change all say
 * the same thing about the same state — and a rule cannot be added without it.
 * Each signal gets a sentence rather than a name, because a reader outside the
 * product cannot look the name up: "overdue" is a label for people who already
 * know the rules, "9% of the tasks are past their due date" is something
 * anybody can act on.
 */
export interface HealthRuleDefinition<K extends string = string> extends HealthRule<K> {
  message: Record<Language, (value: number, context: SignalContext) => string>;
}

/**
 * A rule as a metric declares it, which is everywhere a rule begins: the
 * metric it is about is the entry it is written in, so it is not named again.
 */
export type MetricHealthRule = Omit<HealthRuleDefinition, 'metricKey'>
