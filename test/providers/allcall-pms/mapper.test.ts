import { test } from 'node:test'
import * as assert from 'node:assert'
import mapper from '../../../src/providers/allcall-pms/mapper'
import { FlatNode } from '../../../src/providers/allcall-pms/flatten'

/**
 * Puts a node into the shape the walk hands over.
 *
 * The mapper is given a node plus the context it was found in, never a bare
 * node, so the tests hand it the same thing the client does.
 */
const flat = (node: unknown, extra: Partial<FlatNode> = {}) => ({
  node,
  stageExternalId: '2',
  groupLabel: 'Architecture & Technical Design',
  parentExternalId: '1',
  depth: 1,
  isContainer: false,
  ...extra
} as unknown as Record<string, unknown>)

const task = {
  id: 5,
  wbs: '3.4',
  name: 'Database Architecture',
  description: 'PostgreSQL өгөгдлийн сан',
  start_date: '2026-08-10',
  finish_date: '2026-08-20',
  duration_days: 11,
  status: 'IN_PROGRESS',
  planned_status: 'COMPLETED',
  planned_status_date: '2026-10-01',
  deliverable: 'ERD',
  progress_percent: 0,
  pending_updates: 2,
  detail_url: 'http://evil.example.com/tasks/3.4',
  actions: [
    {
      id: 5,
      user_id: 3,
      user_name: 'Батбэх',
      organization: 'ALLCALL',
      type: 'PROGRESS_CHANGED',
      comment: 'ERD боловсруулсан',
      progress_percent: 100,
      created_at: '2026-08-30T13:24:13.509124Z',
      workflow_status: 'PENDING',
      files: [{ id: 5, name: 'db.jpg', content_type: 'image/jpeg', size_bytes: 170587 }]
    },
    {
      id: 4,
      user_name: 'Батбэх',
      organization: 'ALLCALL',
      type: 'PROGRESS_CHANGED',
      progress_percent: 80,
      created_at: '2026-08-30T13:23:53.330927Z',
      workflow_status: 'APPROVED',
      reviewed_at: '2026-08-31T09:00:00.000000Z',
      reviewer_name: 'Тогтох',
      review_comment: 'test accept',
      files: []
    }
  ]
}

test('maps identity, key and the fields that carry meaning', async () => {
  const item = mapper.mapTask(flat(task))!

  assert.strictEqual(item.source.externalId, '5')
  assert.strictEqual(item.source.externalKey, '3.4')
  assert.strictEqual(item.type, 'task')
  assert.strictEqual(item.title, 'Database Architecture')
  assert.strictEqual(item.dueDate?.toISOString(), new Date('2026-08-20').toISOString())
})

test('translates every provider status onto the stored vocabulary', async () => {
  const cases: Record<string, string> = {
    NOT_STARTED: 'todo',
    IN_PROGRESS: 'in_progress',
    COMPLETED: 'done'
  }

  for (const [provider, canonical] of Object.entries(cases)) {
    const item = mapper.mapTask(flat({ ...task, status: provider }))!
    assert.strictEqual(item.status, canonical, `${provider} should map to ${canonical}`)
  }
})

test('a status outside those three is left unstored rather than guessed at', async () => {
  // The provider documents three. One it has never sent is a change at the
  // other end, and storing it under a guess would put work in the totals under
  // a state nobody decided on.
  assert.strictEqual(mapper.mapTask(flat({ ...task, status: 'ON_HOLD' })), undefined)
})

test('keeps only what the provider itself reports about progress', async () => {
  const item = mapper.mapTask(flat(task))!

  // The source system keeps its own figure at 0 until an update is approved,
  // and that figure is stored as-is.
  assert.strictEqual(item.progress, 0)
  assert.strictEqual(item.pendingCount, 2)

  // What was reported but not accepted is worked out from the actions where
  // metrics are computed, not copied onto the task.
  assert.ok(!('claimedProgress' in item))
})

test('does not invent a completion date the provider never gave', async () => {
  const done = mapper.mapTask(flat({ ...task, status: 'COMPLETED' }))!

  assert.strictEqual(done.status, 'done')
  // The provider has no completion timestamp; guessing one from the due date
  // would put a fabricated value next to real ones.
  assert.ok(!('completedAt' in done))
})

test('skips a record without an identity or an unknown status', async () => {
  assert.strictEqual(mapper.mapTask(flat({ ...task, id: undefined, wbs: undefined })), undefined)
  assert.strictEqual(mapper.mapTask(flat({ ...task, status: 'SOMETHING_NEW' })), undefined)
})

test('maps actions with their author, review state and attachments', async () => {
  const actions = mapper.mapActions(flat(task))

  assert.strictEqual(actions.length, 2)

  const pending = actions.find((action) => action.source.externalId === '5')!
  assert.strictEqual(pending.taskExternalId, '5')
  assert.strictEqual(pending.type, 'progress_reported')
  assert.strictEqual(pending.author?.name, 'Батбэх')
  assert.strictEqual(pending.author?.organization, 'ALLCALL')
  assert.strictEqual(pending.reviewState, 'pending')
  assert.strictEqual(pending.sourceReviewState, 'PENDING')
  assert.strictEqual(pending.attachments[0].name, 'db.jpg')
  assert.strictEqual(pending.attachments[0].sizeBytes, 170587)
  // Nothing has been decided yet.
  assert.strictEqual(pending.resolvedAt, undefined)
})

test('records who decided, when, and why', async () => {
  const accepted = mapper.mapActions(flat(task)).find((a) => a.source.externalId === '4')!

  assert.strictEqual(accepted.reviewState, 'accepted')
  assert.strictEqual(accepted.source.createdAt?.toISOString(), '2026-08-30T13:23:53.330Z')
  assert.strictEqual(accepted.resolvedAt?.toISOString(), '2026-08-31T09:00:00.000Z')
  assert.strictEqual(accepted.reviewComment, 'test accept')
  assert.strictEqual(accepted.reviewer?.name, 'Тогтох')

  // Who reported is kept; who decided is a name only, because that is all the
  // provider sends about a reviewer.
  assert.strictEqual(accepted.author?.organization, 'ALLCALL')

  // The pair of timestamps is what makes the wait measurable: 19.6 hours here.
  const waitedMs = accepted.resolvedAt!.getTime() - accepted.source.createdAt!.getTime()
  assert.ok(waitedMs > 19 * 3600_000 && waitedMs < 20 * 3600_000)
})

test('leaves the decision fields empty while an update is still waiting', async () => {
  const pending = mapper.mapActions(flat(task)).find((a) => a.source.externalId === '5')!

  assert.strictEqual(pending.reviewState, 'pending')
  assert.strictEqual(pending.resolvedAt, undefined)
  assert.strictEqual(pending.reviewer, undefined)
  assert.strictEqual(pending.reviewComment, undefined)
})

test('keeps the reason an update was rejected', async () => {
  const rejected = mapper.mapActions(flat({
    ...task,
    actions: [{
      ...task.actions[0],
      workflow_status: 'REJECTED',
      reviewed_at: '2026-08-31T11:00:00.000000Z',
      reviewer_name: 'Тогтох',
      review_comment: 'ERD дутуу, relationship тодорхойгүй'
    }]
  }))[0]

  assert.strictEqual(rejected.reviewState, 'rejected')
  // The reason is the useful part: a count of rejections explains nothing.
  assert.strictEqual(rejected.reviewComment, 'ERD дутуу, relationship тодорхойгүй')
  assert.ok(rejected.resolvedAt instanceof Date)
})

test('returns no actions for a task that has none', async () => {
  assert.deepStrictEqual(mapper.mapActions(flat({ ...task, actions: [] })), [])
  assert.deepStrictEqual(mapper.mapActions(flat({ ...task, actions: undefined })), [])
})

test('carries the phase and division it was found in', async () => {
  const item = mapper.mapTask(flat(task))!

  assert.strictEqual(item.stageExternalId, '2')
  assert.strictEqual(item.groupLabel, 'Architecture & Technical Design')
  assert.strictEqual(item.parentExternalId, '1')
})

test('a node with nothing above it carries nothing above it', async () => {
  const item = mapper.mapTask(
    flat(task, { stageExternalId: undefined, groupLabel: undefined, parentExternalId: undefined })
  )!

  assert.strictEqual(item.stageExternalId, undefined)
  assert.strictEqual(item.groupLabel, undefined)
  assert.strictEqual(item.parentExternalId, undefined)
})

test('says whether it is a heading, taking the walk\'s word for it', async () => {
  assert.strictEqual(mapper.mapTask(flat(task))!.isContainer, false)
  assert.strictEqual(mapper.mapTask(flat(task, { isContainer: true }))!.isContainer, true)
})
