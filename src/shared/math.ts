/**
 * Four decimals: enough for a ratio, short enough to compare exactly.
 *
 * Shared because the core and every provider round what they measure, and two
 * roundings of the same figure are how a stored number and a recomputed one
 * come to differ in the last place.
 */
export function round (value: number): number {
  return Math.round(value * 10_000) / 10_000
}
