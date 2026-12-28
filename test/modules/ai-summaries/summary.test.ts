import { test } from 'node:test'
import * as assert from 'node:assert'
import { Types } from 'mongoose'
import { build, connectLlm, resetDatabase, signIn } from '../../helper'
import { setChatModelFactory } from '../../../src/modules/llms/resolve'
import { generateSummary } from '../../../src/modules/ai-summaries/summary.service'
import { ScriptedChatModel, Turn } from './fake-model'
import { MetricKey, metricDefinition } from '../../../src/modules/metrics/metric-catalog'
import { systemPrompt } from '../../../src/modules/ai-summaries/prompt'

async function setup (t: any, options: { llm?: boolean } = {}) {
  const app = await build(t)
  await resetDatabase(app)
  const admin = await signIn(app, { org: 'Alpha', role: 'admin' })

  // A project points at a connected model, or at none — there is no fallback.
  const llm = options.llm === false ? undefined : await connectLlm(app, admin.organization._id)

  const project = await app.models.Project.create({
    orgId: admin.organization._id,
    name: '112 System',
    llmId: llm?._id
  })

  const scope = { orgId: admin.organization._id, projectId: project._id }

  // An AllCall project, so the approval figures below are its own and its
  // approvals tool is offered.
  await app.models.Integration.create({
    ...scope,
    provider: 'allcall_pms',
    role: 'tasks',
    name: 'PMS',
    config: {},
    credentials: { keyId: 'test', ciphertext: 'x', iv: 'y', authTag: 'z' },
    credentialHint: 'x'
  })

  /**
   * Written relative to now, because validation only accepts measurements from
   * inside the period the summary covers. A fixed date in the past would make
   * every fixture fall out of the window as the calendar moves.
   */
  const setMetric = async (metricKey: string, value: number, daysAgo = 0) => {
    const at = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)

    // The unit comes from the catalog, the way the collector writes it: a
    // ratio judged as a count would be checked with half a unit of room, which
    // on a scale of zero to one is no check at all.
    const definition = metricDefinition(metricKey as MetricKey)

    await app.models.MetricSnapshot.create({
      ...scope,
      metricKey,
      kind: definition?.kind ?? 'level',
      unit: definition?.unit ?? 'count',
      value,
      dimensionKey: '',
      periodStart: at,
      periodEnd: new Date(at.getTime() + 24 * 60 * 60 * 1000),
      computedAt: at
    })
  }

  const withModel = (script: Turn[]) => {
    const fake = new ScriptedChatModel(script)
    setChatModelFactory(() => fake as never)
    t.after(() => setChatModelFactory(undefined))
    return fake
  }

  return { app, admin, scope, project, setMetric, withModel }
}

const submit = (drivers: unknown[], extra: Record<string, unknown> = {}): Turn => ({
  final: {
    headline: 'Батлалт хүлээж байна',
    summary: 'Хоёр шинэчлэлт шийдвэр хүлээж байна.',
    severity: 'attention',
    drivers,
    ...extra
  }
})

test('the model reaches the data through the tools and its claims are kept', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)
  await setMetric('oldest_pending_hours', 76)

  const fake = withModel([
    { calls: [{ name: 'get_project_overview' }] },
    submit([
      { metricKey: 'pending_actions', to: 2, note: 'waiting' },
      { metricKey: 'oldest_pending_hours', to: 76, note: 'oldest' }
    ])
  ])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, true)
  assert.strictEqual(result.drivers.length, 2)
  assert.ok(result.toolCalls.includes('get_project_overview'))

  // Every project tool was offered to the model.
  assert.ok(fake.boundToolNames.includes('get_project_overview'))
  assert.ok(fake.boundToolNames.includes('compare_periods'))
  assert.ok(fake.boundToolNames.includes('list_pending_approvals'))

  // And only the ones meant for it: a tool written for somebody's weekly
  // report hands the summary per-task figures it could state but not support.
  assert.ok(!fake.boundToolNames.includes('list_tasks'))
  assert.ok(!fake.boundToolNames.includes('list_stages'))

  // The tool result was fed back, so the second turn saw the data.
  assert.ok(fake.invocations[1].some((message) => message.getType() === 'tool'))
})

test('a claim about a metric nobody measured invalidates the summary', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)

  withModel([submit([
    { metricKey: 'pending_actions', to: 2, note: 'real' },
    { metricKey: 'sprint_velocity', to: 36, note: 'invented' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  // A plausible wrong figure is worse here than no summary, so the whole answer
  // is marked unvalidated and the invented claim is dropped.
  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.drivers.map((driver) => driver.metricKey), ['pending_actions'])
})

test('a value that was never recorded invalidates the summary', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)

  withModel([submit([{ metricKey: 'pending_actions', to: 40, note: 'wrong number' }])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.drivers, [])
})

test('a rounded value is accepted as reporting the measurement', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('oldest_pending_hours', 21.2)

  withModel([submit([{ metricKey: 'oldest_pending_hours', to: 21, note: 'about a day' }])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  // Rounding 21.2 to 21 is reporting the number, not inventing one.
  assert.strictEqual(result.validated, true)
  assert.strictEqual(result.drivers.length, 1)
})

test('a summary with no claims at all is not treated as validated', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)

  withModel([submit([])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
})

test('the language asked for reaches the instructions', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)

  const fake = withModel([submit([{ metricKey: 'pending_actions', to: 2, note: 'n' }])])
  await generateSummary(app, { ...scope, language: 'en' })

  // Content can be a string or a list of blocks, so it is serialised before
  // being searched.
  const system = JSON.stringify(fake.invocations[0].map((message) => message.content))
  assert.match(system, /English/)
  assert.match(system, /112 System/)
  // The rule that matters most is stated to the model as well as enforced after.
  assert.match(system, /must come from a tool result/)
})

test('a project with no model connected says so plainly', async (t) => {
  const { app, scope } = await setup(t, { llm: false })

  // Choosing a model on the user's behalf would spend their money on something
  // they never picked, so nothing is chosen for them.
  await assert.rejects(
    () => generateSummary(app, { ...scope, language: 'mn' }),
    (err: any) => err.statusCode === 503 && /No model is selected/.test(err.message)
  )
})

test('a model that never submits does not produce a summary', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)

  // Calls a tool every turn and never answers, so the agent's recursion limit
  // stops it rather than the run continuing indefinitely.
  withModel(Array.from({ length: 30 }, () => ({ calls: [{ name: 'get_project_overview' }] })))

  await assert.rejects(() => generateSummary(app, { ...scope, language: 'mn' }))
})

test('a project of another organization cannot be summarised', async (t) => {
  const { app, withModel } = await setup(t)
  withModel([submit([])])

  await assert.rejects(() => generateSummary(app, {
    orgId: new Types.ObjectId(),
    projectId: new Types.ObjectId(),
    language: 'mn'
  }))
})

test('only Projense\'s own tools are offered when no source server is given', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)
  await setMetric('pending_actions', 2)

  const fake = withModel([submit([{ metricKey: 'pending_actions', to: 2, note: 'n' }])])
  await generateSummary(app, { ...scope, language: 'mn' })

  assert.ok(fake.boundToolNames.includes('get_project_overview'))
  assert.ok(fake.boundToolNames.includes('compare_periods'))
  // A source system's server is passed per call rather than configured
  // globally, so nothing external is reached unless a caller asks for it.
  assert.strictEqual(fake.boundToolNames.filter((name) => name.startsWith('jira')).length, 0)
})

test('an older measurement given as the current one invalidates the summary', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  // The same metric, moving through the week. `get_metric_series` hands the
  // model the whole run, and picking the wrong row out of it is the easiest
  // mistake it can make.
  await setMetric('overdue_ratio', 0.1864, 6)
  await setMetric('overdue_ratio', 0.2203, 3)
  await setMetric('overdue_ratio', 0.2542, 0)

  withModel([submit([{ metricKey: 'overdue_ratio', to: 0.1864, note: 'overdue' }])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  // 0.1864 was measured, and six days ago it was the answer. It is not the
  // answer now, and "now" is what a driver's `to` claims to be.
  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.drivers, [])
})

test('the current value is accepted even when the metric moved', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  await setMetric('overdue_ratio', 0.1864, 6)
  await setMetric('overdue_ratio', 0.2542, 0)

  withModel([submit([
    { metricKey: 'overdue_ratio', from: 0.1864, to: 0.2542, note: 'rising' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  // The comparison is what a reader wants, and both ends of it were measured.
  assert.strictEqual(result.validated, true)
  assert.strictEqual(result.drivers.length, 1)
})

test('a comparison against a value from before both windows is refused', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  // Three weeks back: outside the period and outside the one before it, which
  // together are the whole of what `compare_periods` can see.
  await setMetric('overdue_ratio', 0.05, 21)
  await setMetric('overdue_ratio', 0.2542, 0)

  withModel([submit([
    { metricKey: 'overdue_ratio', from: 0.05, to: 0.2542, note: 'up fivefold' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  // "Up fivefold this week" would be a claim the week cannot support.
  assert.strictEqual(result.validated, false)
})

test("a level's period average is refused: it was true on no day", async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  // Thirteen, fourteen, fifteen overdue. The average is fourteen and the
  // backlog stands at fifteen; "fourteen overdue" describes no moment of the
  // week, and no tool reports it for a level any more.
  await setMetric('tasks_overdue', 13, 5)
  await setMetric('tasks_overdue', 14, 3)
  await setMetric('tasks_overdue', 15, 0)

  withModel([submit([
    { metricKey: 'tasks_overdue', to: 14, note: 'rising week over week' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.rejected.map((item) => [item.metricKey, item.reason]), [
    ['tasks_overdue', 'value_not_measured']
  ])
})

test("a level's earlier window is read where it ended, not averaged", async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  // The week before ran 11, 11, 16 and ended on 16. Its average is 12.67, a
  // figure `compare_periods` no longer hands back for a level.
  await setMetric('tasks_overdue', 11, 13)
  await setMetric('tasks_overdue', 11, 11)
  await setMetric('tasks_overdue', 16, 8)
  await setMetric('tasks_overdue', 19, 0)

  withModel([submit([
    { metricKey: 'tasks_overdue', from: 12.67, to: 19, note: 'rising' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.rejected.map((item) => [item.metricKey, item.reason]), [
    ['tasks_overdue', 'comparison_not_measured']
  ])
})

test('a level compared against where the earlier week ended is accepted', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  // What `compare_periods` now hands back for a level: where each window
  // ended. Sixteen is the week before's closing figure — it is in neither this
  // week's readings nor that week's average of 12.67, and it is the only
  // number the model was given for the earlier end of the comparison.
  await setMetric('tasks_overdue', 11, 12)
  await setMetric('tasks_overdue', 11, 10)
  await setMetric('tasks_overdue', 16, 8)
  await setMetric('tasks_overdue', 19, 5)
  await setMetric('tasks_overdue', 19, 3)
  await setMetric('tasks_overdue', 19, 0)

  withModel([submit([
    { metricKey: 'tasks_overdue', from: 16, to: 19, note: 'still climbing' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, true)
  assert.strictEqual(result.drivers.length, 1)
})

test('a metric measured only before the period counts as unmeasured', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  await setMetric('pending_actions', 2, 0)
  await setMetric('oldest_pending_hours', 76, 30)

  withModel([submit([
    { metricKey: 'pending_actions', to: 2, note: 'waiting' },
    { metricKey: 'oldest_pending_hours', to: 76, note: 'oldest' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  // A measurement from outside the window is not evidence for a summary about
  // the window, so the claim resting on it goes.
  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.drivers.map((driver) => driver.metricKey), ['pending_actions'])

  // And it is named rather than only dropped: a summary of two numbers above
  // one piece of evidence otherwise says something failed without saying what.
  assert.deepStrictEqual(result.rejected, [
    { metricKey: 'oldest_pending_hours', from: undefined, to: 76, reason: 'not_measured' }
  ])
})

test('a claim on a metric the catalogue has retired is refused', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  await setMetric('tasks_overdue', 19, 1)

  // `activities_reported` was measured for weeks and then dropped from the
  // catalogue. Its rows outlive it, so without this the model could rest a
  // claim on a metric the product has stopped keeping — and the figure would
  // check out against those rows.
  await app.models.MetricSnapshot.create({
    ...scope,
    metricKey: 'activities_reported',
    kind: 'flow',
    unit: 'count',
    value: 3,
    dimensionKey: '',
    periodStart: new Date(Date.now() - 86_400_000),
    periodEnd: new Date(),
    computedAt: new Date()
  })

  withModel([submit([
    { metricKey: 'tasks_overdue', to: 19, note: 'climbing' },
    { metricKey: 'activities_reported', to: 3, note: 'three updates' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.drivers.map((driver) => driver.metricKey), ['tasks_overdue'])
  // Told apart from "nobody measured it": that reading sends somebody looking
  // for a collector that failed, and nothing has failed here.
  assert.deepStrictEqual(result.rejected.map((item) => [item.metricKey, item.reason]), [
    ['activities_reported', 'not_a_metric']
  ])
})

test('a figure that matches no measurement is named with what was wrong', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  await setMetric('tasks_overdue', 19, 1)
  await setMetric('tasks_overdue', 18, 3)

  withModel([submit([
    { metricKey: 'tasks_overdue', to: 45, note: 'climbing' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.rejected.map((item) => [item.metricKey, item.reason]), [
    ['tasks_overdue', 'value_not_measured']
  ])
})

test('a comparison against nothing is told apart from a figure against nothing', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  // The figure itself is real; only what it is compared with was never seen.
  await setMetric('tasks_overdue', 19, 1)
  await setMetric('tasks_overdue', 18, 3)
  await setMetric('tasks_overdue', 18, 9)

  withModel([submit([
    { metricKey: 'tasks_overdue', from: 4, to: 19, note: 'climbing' }
  ])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, false)
  assert.deepStrictEqual(result.rejected.map((item) => [item.metricKey, item.from, item.reason]), [
    ['tasks_overdue', 4, 'comparison_not_measured']
  ])
})

test('a summary that survives the check carries nothing rejected', async (t) => {
  const { app, scope, setMetric, withModel } = await setup(t)

  await setMetric('tasks_overdue', 19, 1)
  await setMetric('tasks_overdue', 18, 3)

  withModel([submit([{ metricKey: 'tasks_overdue', to: 19, note: 'climbing' }])])

  const result = await generateSummary(app, { ...scope, language: 'mn' })

  assert.strictEqual(result.validated, true)
  assert.deepStrictEqual(result.rejected, [])
})

test("the instructions point at a provider's tools only when the project has them", () => {
  const hint = 'list_pending_approvals when updates are waiting, to say who is waiting on what.'

  assert.ok(!systemPrompt('mn', '112 System').includes('list_pending_approvals'))
  assert.ok(systemPrompt('mn', '112 System', [hint]).includes(`3. ${hint}`))
})

test('the instructions say how each unit is written', () => {
  const instructions = systemPrompt('mn', '112 System')

  // The metric keys are not listed here any more: every value arrives with
  // its own `unit`, and a second list would be one more thing to keep in step
  // with the catalogue. What the data cannot say is how to write the number.
  for (const unit of ['ratio', 'hours', 'count']) {
    assert.ok(instructions.includes(`\`${unit}\``), `${unit} is not explained in the instructions`)
  }

  // And the differences the rules exist for are stated, not implied.
  assert.match(instructions, /never "0\.26"/)
  assert.match(instructions, /Do not state it for a ratio/)
  // The model had been writing "(overdue_ratio 0.3051)" into the prose, which
  // is the evidence row leaking into the sentence a manager reads.
  assert.match(instructions, /Never put a metricKey or a raw value in a sentence/)
})
