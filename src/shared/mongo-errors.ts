/**
 * Reading what the database refused, and why.
 *
 * A write that violates a unique index comes back as error 11000 with the
 * index's key pattern attached. Testing only the code says a duplicate
 * happened; testing the pattern says which one. That matters wherever a
 * collection has more than one unique index — `recipients` is
 * unique on both `{ orgId, email }` and `unsubscribeToken`, and a caller that
 * cannot tell them apart will report the wrong thing to somebody.
 *
 * Used with a field even where a collection has only one unique index today,
 * so that adding a second one later cannot quietly turn a correct message into
 * a wrong one.
 */
interface DuplicateKeyError {
  code?: number;
  keyPattern?: Record<string, unknown>;
}

/**
 * True when the write collided with any unique index.
 *
 * `null` and `undefined` are answered rather than thrown on: `throw undefined`
 * is legal, so a `catch` block can hold one, and a helper that fails while
 * asking what went wrong replaces a clear error with a confusing one.
 */
export function isDuplicateKey (err: unknown): boolean {
  return (err as DuplicateKeyError | null)?.code === 11000
}

/** True when the write collided with an index that covers the given field. */
export function isDuplicateKeyOn (err: unknown, field: string): boolean {
  const candidate = err as DuplicateKeyError | null

  return candidate?.code === 11000 &&
    candidate.keyPattern != null &&
    field in candidate.keyPattern
}
