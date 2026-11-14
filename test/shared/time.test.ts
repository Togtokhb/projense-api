import { test } from 'node:test'
import * as assert from 'node:assert'
import { dayBounds, instantOnDate, localDateKey, localTime, weekBounds } from '../../src/shared/time'

const UB = 'Asia/Ulaanbaatar'

test('a local day starts at local midnight, not at UTC midnight', async () => {
  // Ulaanbaatar is eight hours ahead, so the day begins at 16:00 UTC the day
  // before. Computing this in UTC would move every boundary by eight hours.
  const bounds = dayBounds(new Date('2026-09-01T14:30:00Z'), UB)

  assert.strictEqual(bounds.key, '2026-09-01')
  assert.strictEqual(bounds.start.toISOString(), '2026-08-31T16:00:00.000Z')
  assert.strictEqual(bounds.end.toISOString(), '2026-09-01T16:00:00.000Z')
})

test('an instant just after local midnight belongs to the new day', async () => {
  // 00:30 local on 1 September is still 31 August in UTC.
  assert.strictEqual(localDateKey(new Date('2026-08-31T16:30:00Z'), UB), '2026-09-01')
  assert.strictEqual(localDateKey(new Date('2026-08-31T15:59:00Z'), UB), '2026-08-31')
})

test('local time is reported in the given zone', async () => {
  assert.deepStrictEqual(localTime(new Date('2026-08-31T16:30:00Z'), UB), { hour: 0, minute: 30 })
  assert.deepStrictEqual(localTime(new Date('2026-09-01T14:30:00Z'), UB), { hour: 22, minute: 30 })
})

test('a different zone gives different boundaries for the same instant', async () => {
  const instant = new Date('2026-09-01T14:30:00Z')

  assert.strictEqual(localDateKey(instant, 'UTC'), '2026-09-01')
  assert.strictEqual(localDateKey(instant, 'Pacific/Auckland'), '2026-09-02')
})

test('a week runs from local Monday midnight to the next', async () => {
  // Sunday 18 October, 23:30 local, is still Sunday 15:30 UTC.
  const week = weekBounds(new Date('2026-10-18T15:30:00Z'), UB)

  assert.strictEqual(week.firstDay, '2026-10-12')
  assert.strictEqual(week.lastDay, '2026-10-18')
  assert.strictEqual(week.start.toISOString(), '2026-10-11T16:00:00.000Z')
  assert.strictEqual(week.end.toISOString(), '2026-10-18T16:00:00.000Z')
})

test('local Monday just after midnight starts a new week, though UTC is still Sunday', async () => {
  const week = weekBounds(new Date('2026-10-18T16:30:00Z'), UB)

  assert.strictEqual(week.firstDay, '2026-10-19')
  assert.strictEqual(week.lastDay, '2026-10-25')
})

test('a local date is turned into an instant on that date', async () => {
  assert.strictEqual(localDateKey(instantOnDate('2026-09-09', UB), UB), '2026-09-09')
  assert.strictEqual(localDateKey(instantOnDate('2026-09-09', 'Pacific/Kiritimati'), 'Pacific/Kiritimati'), '2026-09-09')
  assert.strictEqual(localDateKey(instantOnDate('2026-09-09', 'Pacific/Pago_Pago'), 'Pacific/Pago_Pago'), '2026-09-09')
})
