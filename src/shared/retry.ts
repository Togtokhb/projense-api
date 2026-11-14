/**
 * How long to wait before trying again, for work that fails in ways which
 * might clear up: a source system briefly unreachable, a mail service
 * answering with a 500.
 *
 * Only the delays are shared by the two things that retry. How attempts are
 * counted differs on purpose — a connection gets three a day, a message three
 * in its life.
 */
export const RETRY_DELAYS_MS = [15 * 60 * 1000, 45 * 60 * 1000, 2 * 60 * 60 * 1000]

export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length

/** The wait before the attempt after `attempts`, or nothing when there is none left. */
export function retryDelayMs (attempts: number): number | undefined {
  return RETRY_DELAYS_MS[attempts - 1]
}
