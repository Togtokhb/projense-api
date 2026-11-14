import { test } from 'node:test'
import * as assert from 'node:assert'
import { DigestData, digestHtml, digestSubject, digestText } from '../../../src/modules/mail/templates/digest'

/** Templates are pure functions, so a report is checked with data alone. */
function data (overrides: Partial<DigestData> = {}): DigestData {
  return {
    projectName: '112 System',
    projectId: '6a9f0000000000000000000a',
    language: 'mn',
    appUrl: 'https://projense.test',
    periodLabel: '2026-08-29 — 2026-09-04',
    health: 'at_risk',
    signals: [],
    stale: false,
    metrics: {
      progressRatio: 0.68,
      expectedProgressRatio: 0.82,
      rows: [
        { key: 'tasks_overdue', label: 'Хугацаа хэтэрсэн ажил', value: 6, unit: 'count' },
        { key: 'pending_actions', label: 'Батлалт хүлээж буй ажил', value: 8, unit: 'count' },
        { key: 'oldest_pending_hours', label: 'Хамгийн эртний батлалт хүлээж буй ажил', value: 76, unit: 'hours' }
      ]
    },
    changes: [{ key: 'pending_actions', from: 5, to: 8, direction: 'down_is_good' }],
    insights: [{
      severity: 'high',
      title: '8 шинэчлэлт батлалт хүлээж байна',
      body: 'Хамгийн эртнийх нь 76 цаг болсон.'
    }],
    ...overrides
  }
}

test('the report leads with where the project stands', async () => {
  const html = digestHtml(data())

  assert.match(html, /112 System/)
  assert.match(html, /ЭРСДЭЛТЭЙ/)
  assert.match(html, /2026-08-29/)
})

test('a figure carries the way it moved, and what that means', async () => {
  const html = digestHtml(data())

  // Up three is up three either way; whether that is good news is the metric's
  // own direction, and the colour is the only thing in the report that says it.
  assert.match(html, /&#9650;3/)
  assert.match(html, /#dc2626/)
})

test('a number with nothing to compare against is shown without a movement', async () => {
  const html = digestHtml(data({ changes: [] }))

  assert.ok(!html.includes('&#9650;'))
  assert.ok(!html.includes('&#9660;'))
  // The current figures are still shown.
  assert.match(html, /68%/)
})

test('a quiet week drops the section rather than filling it', async () => {
  const html = digestHtml(data({ insights: [] }))

  // A heading over the words "nothing happened" is a row that exists to hold
  // an absence. The figures above already say the week was quiet.
  assert.ok(!html.includes('Анхаарах зүйл'))
})

test('the summary is shown as written, with nothing added over it', async () => {
  // How far a figure can be trusted is answered in the interface, by somebody
  // who can open the project and look. This report carries the sentences.
  const summary = { headline: 'Батлалт удааширсан', text: 'Хоёр дахин уртассан.' }

  const html = digestHtml(data({ summary }))
  assert.match(html, /Хоёр дахин уртассан/)
  assert.match(digestText(data({ summary })), /Хоёр дахин уртассан/)

  // The headline repeats the verdict a few lines above it in weaker words.
  assert.ok(!html.includes('Батлалт удааширсан'))
})

test('the report is written in the project\'s language', async () => {
  // A provider's rows arrive already labelled in the project's language; the
  // template writes everything else in it.
  const english = data({
    language: 'en',
    metrics: {
      rows: [
        { key: 'tasks_overdue', label: 'Overdue work', value: 6, unit: 'count' },
        { key: 'pending_actions', label: 'Waiting for approval', value: 8, unit: 'count' }
      ]
    }
  })

  assert.match(digestSubject(english), /Weekly report/)
  assert.match(digestHtml(english), /AT RISK/)
  assert.match(digestHtml(english), /Overdue/)
  assert.match(digestHtml(english), /Waiting for approval/)

  assert.match(digestSubject(data()), /Долоо хоногийн тайлан/)

  // The project's name comes first, not `Projense`. Somebody watching several
  // needs to know which one this is about before anything else, and the
  // sender's name already says where it came from.
  assert.match(digestSubject(data()), /^112 System — /)
})

test('there is a plain-text version carrying the same figures', async () => {
  const text = digestText(data())

  // Some clients show nothing else, and a report nobody can read is not a
  // report.
  assert.match(text, /112 System/)
  assert.match(text, /68%/)
  assert.match(text, /8/)
  assert.match(text, /projense\.test\/projects\//)
  assert.ok(!text.includes('<'))
})

test('text from the data cannot break out of the markup', async () => {
  const html = digestHtml(data({
    projectName: '<script>alert(1)</script>',
    insights: [{ severity: 'high', title: '"><img src=x>', body: 'a & b' }]
  }))

  assert.ok(!html.includes('<script>'))
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /a &amp; b/)
})

test('styles are inline, because mail clients drop the alternative', async () => {
  const html = digestHtml(data())

  assert.ok(!html.includes('<style'))
  assert.match(html, /style="/)
})

test('stale data is said plainly rather than presented as current', async () => {
  const html = digestHtml(data({ stale: true }))
  const text = digestText(data({ stale: true }))

  // The report is read away from the product, where nobody can check how old
  // the numbers are — and every figure in it is one of them.
  assert.match(html, /хуучирсан байж болно/)
  assert.match(text, /хуучирсан байж болно/)
})

test('the verdict carries the reasons behind it', async () => {
  const withSignals = data({
    health: 'at_risk',
    signals: [
      { signal: 'overdue', severity: 'at_risk' as const, value: 0.15 },
      { signal: 'schedule', severity: 'at_risk' as const, value: -0.11 }
    ]
  })

  // On its own the word is a label a reader has to take on trust. The lines
  // under it are what somebody acts on, and they are the same ones the project
  // screen shows.
  for (const out of [digestHtml(withSignals), digestText(withSignals)]) {
    assert.match(out, /ЭРСДЭЛТЭЙ/)
    assert.match(out, /15% нь хугацаа хэтэрсэн/)
  }
})

test('the schedule is said by the track, not again in the reasons', async () => {
  const withSignals = data({
    signals: [{ signal: 'schedule', severity: 'at_risk' as const, value: -0.14 }]
  })

  // Spelled out in the list it is the same fact a third time: the fill, the
  // mark on it, and then a sentence.
  for (const out of [digestHtml(withSignals), digestText(withSignals)]) {
    assert.match(out, /Хуваариасаа 14%-аар хоцорсон/)
    assert.ok(!out.includes('хоцорч байна'))
  }
})

test('a verdict with nothing behind it says only itself', async () => {
  const text = digestText(data({ health: 'healthy', signals: [] }))

  assert.match(text, /ХЭВИЙН/)
  // No empty list, no "nothing to report" line: a healthy project has no
  // reasons to give, and inventing a row to hold that is noise.
  assert.doesNotMatch(text, /·/)
})

test('a signal nobody has worded still says something', async () => {
  const html = digestHtml(data({
    signals: [{ signal: 'budget_overrun', severity: 'critical' as const, value: 42 }]
  }))

  // A reason missing from the list would make the verdict look unexplained.
  assert.match(html, /budget_overrun/)
  assert.match(html, /42/)
})

test('the report words the schedule line from the same pair as the screen', async () => {
  const withSignals = data({
    health: 'at_risk',
    signals: [{ signal: 'schedule', severity: 'at_risk' as const, value: -0.1242 }],
    metrics: {
      progressRatio: 0.2029,
      expectedProgressRatio: 0.3271,
      rows: [{ key: 'pending_actions', label: 'Батлалт хүлээж буй ажил', value: 8, unit: 'count' }]
    }
  })

  // 20% and 33% are what the report prints; 13 is what subtracting them gives.
  // The variance metric alone would have said 12 here.
  for (const out of [digestHtml(withSignals), digestText(withSignals)]) {
    assert.match(out, /Хуваариасаа 13%-аар хоцорсон/)
  }
})

test('a long wait is said in days, because nobody counts past two of them', async () => {
  const html = digestHtml(data({
    metrics: {
      progressRatio: 0.68,
      rows: [{
        key: 'oldest_pending_hours',
        label: 'Хамгийн эртний батлалт хүлээж буй ажил',
        value: 76,
        unit: 'hours'
      }]
    }
  }))

  assert.match(html, /3 хоног/)
  assert.ok(!html.includes('76ц'))
})
