/**
 * Fields that belong to the machine, not to the person who made the request.
 *
 * `updatedAt` moves on every write and says nothing a reader wants; the rest
 * are bookkeeping. Leaving them in would put a line in every entry that is
 * true, uninteresting, and present every time — which is how a record stops
 * being read.
 */
const IGNORED = new Set(['_id', '__v', 'createdAt', 'updatedAt'])

export interface Change {
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/**
 * What changed between two versions of a record, and nothing else.
 *
 * Only the fields that moved. Storing both documents in full would write a
 * dozen unchanged values twice for a renamed project, and the one field that
 * matters would be somewhere in the middle of them.
 *
 * Both sides come from stored documents, never from the request body. The body
 * of an integration or a model connection carries the credential in plain text;
 * the stored document does not, because those fields are `select: false` and
 * never come back from a read. That is the whole of the protection here, and it
 * only holds as long as nothing hands this a request.
 *
 * A missing side is a creation or a deletion rather than a diff: everything is
 * new, or everything is gone, and the whole record is the answer.
 */
export function changeBetween (
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined
): Change | undefined {
  if (!before && !after) return undefined
  if (!before) return { before: null, after: strip(after!) }
  if (!after) return { before: strip(before), after: null }

  const left = strip(before)
  const right = strip(after)

  const changed: Change = { before: {}, after: {} }
  for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (same(left[field], right[field])) continue
    // Absent on one side is kept absent rather than written as null: a field
    // that was never set and a field set to nothing are different answers, and
    // this codebase relies on the difference elsewhere.
    if (field in left) changed.before![field] = left[field]
    if (field in right) changed.after![field] = right[field]
  }

  return Object.keys(changed.before!).length + Object.keys(changed.after!).length > 0
    ? changed
    : undefined
}

function strip (document: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(document)) {
    if (!IGNORED.has(field)) kept[field] = value
  }
  return kept
}

/**
 * Compared through JSON, which is enough here: the values are dates, numbers,
 * strings, identifiers and small objects, and all of them serialise to
 * something that differs exactly when they do.
 */
function same (left: unknown, right: unknown): boolean {
  if (left === right) return true
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}
