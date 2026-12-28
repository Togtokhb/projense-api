import { test } from 'node:test'
import * as assert from 'node:assert'
import { DigestData, digestHtml, digestSubject, digestText } from '../../../src/modules/mail/templates/digest'
import metricTrend from '../../../src/modules/insights/detectors/metric-trend.detector'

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

test('a trend finding reads as its figures, then what they mean', async () => {
  const [found] = metricTrend.detect({
    recent: new Map([['tasks_overdue', { value: 0, samples: 7 }]]),
    previous: new Map([['tasks_overdue', { value: 23, samples: 7 }]]),
    health: null
  })

  for (const language of ['mn', 'en'] as const) {
    const insights = [{ severity: found.severity, title: found.title[language], body: found.body[language] }]
    const text = digestText(data({ language, insights }))
    const html = digestHtml(data({ language, insights }))

    assert.ok(text.includes(`  - ${found.title[language]}\n    ${found.body[language]}\n`), text)
    const [title, body] = [html.indexOf(found.title[language]), html.indexOf(found.body[language])]
    assert.ok(title !== -1 && title < body, language)
    for (const out of [text, html]) {
      assert.doesNotMatch(out, /долоо хоногийн эцэст|end of the last seven days/, language)
    }
  }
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

const TASKS: DigestData['tasks'] = {
  completed: { total: 1, items: [{ key: '3.8.5', title: 'GIS Prototype', completedOn: '2026-09-02' }] },
  overdue: {
    total: 13,
    items: [
      { key: '4.1.1', title: 'Хэрэглэгчийн бүртгэл', daysOverdue: 14, startDate: '2026-08-10', dueDate: '2026-08-21' },
      { key: '4.1.10', title: 'RBAC', daysOverdue: 3, startDate: '2026-08-10', dueDate: '2026-09-01' }
    ]
  },
  planned: { total: 2, items: [{ key: '4.2.8', title: 'SIP trunk', startDate: '2026-08-31', dueDate: '2026-09-13' }] }
}

test('the work behind the figures is named, a few tasks to a list', async () => {
  const html = digestHtml(data({ tasks: TASKS }))

  assert.match(html, /Өнгөрсөн долоо хоногт дууссан · 1/)
  assert.match(html, /GIS Prototype/)
  assert.match(html, /09\/02/)

  // How late, not how far along: a reported figure nobody has accepted reads
  // as nothing done.
  assert.match(html, /Хугацаа хэтэрсэн · 13/)
  assert.match(html, /14 хоног/)
  assert.match(html, /бусад 11 ажил/)

  assert.match(html, /Энэ долоо хоногт төлөвлөсөн · 2/)
  assert.match(html, /08\/31 – 09\/13/)
  assert.match(html, /бусад 1 ажил/)

  const order = ['Анхаарах зүйл', 'долоо хоногт дууссан', 'Хугацаа хэтэрсэн ·', 'долоо хоногт төлөвлөсөн']
    .map((title) => html.indexOf(title))
  assert.deepStrictEqual(order, [...order].sort((a, b) => a - b))
})

test('a list with nothing in it says so, and a project with no tasks gets none', async () => {
  const none = { total: 0, items: [] }
  const quiet = digestHtml(data({ tasks: { ...TASKS!, completed: none } }))

  assert.match(quiet, /Хаагдсан ажил алга/)
  assert.ok(!quiet.includes('долоо хоногт дууссан · 0'))

  for (const tasks of [undefined, { completed: none, overdue: none, planned: none }]) {
    const html = digestHtml(data({ tasks }))
    assert.ok(!html.includes('Хаагдсан ажил алга'))
    assert.ok(!html.includes('Хугацаа хэтэрсэн ажил алга'))
    assert.ok(!digestText(data({ tasks })).includes('ТӨЛӨВЛӨСӨН'))
  }
})

test('the plain-text version names the same tasks', async () => {
  const text = digestText(data({ tasks: TASKS, language: 'en' }))

  assert.match(text, /OVERDUE · 13/)
  assert.match(text, /- 4\.1\.1 Хэрэглэгчийн бүртгэл — 14 days/)
  assert.match(text, /and 11 more/)
  assert.match(text, /- 4\.2\.8 SIP trunk — 08\/31 – 09\/13/)
  assert.ok(!text.includes('<'))
})

test('a task name from the source cannot break out of the markup', async () => {
  const html = digestHtml(data({
    tasks: { ...TASKS!, overdue: { total: 1, items: [{ key: '"><b>', title: '<img src=x onerror=1>', daysOverdue: 2 }] } }
  }))

  assert.ok(!html.includes('<img src=x'))
  assert.ok(!html.includes('"><b>'))
  assert.match(html, /&lt;img src=x onerror=1&gt;/)
})

test('late work waiting on somebody else says who, beside how late it is', async () => {
  const [first, second] = TASKS!.overdue.items
  const tasks = {
    ...TASKS!,
    overdue: {
      total: 2,
      items: [
        { ...first, note: { label: 'Батлалт хүлээж байна', days: 9 } },
        { ...second, note: { label: 'Батлалт хүлээж байна' } }
      ]
    }
  }

  assert.match(digestHtml(data({ tasks })), /14 хоног \(9 хоног Батлалт хүлээж байна\)/)
  assert.match(digestText(data({ tasks })), /RBAC — 3 хоног \(Батлалт хүлээж байна\)/)

  const english = { ...tasks.overdue.items[0], note: { label: 'Awaiting approval', days: 9 } }
  assert.match(
    digestText(data({ language: 'en', tasks: { ...tasks, overdue: { total: 1, items: [english] } } })),
    /14 days \(Awaiting approval, 9 days\)/
  )
})
