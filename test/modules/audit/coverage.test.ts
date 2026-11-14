import { test } from 'node:test'
import * as assert from 'node:assert'
import { build } from '../../helper'

/**
 * Every endpoint that changes something names its audit action in its own
 * `config`. A gap is silent at runtime — an endpoint nobody records — and
 * silence is what an audit log must never produce.
 */
test('no endpoint can change something without leaving a trace', async (t) => {
  const app = await build(t)

  assert.deepStrictEqual(
    app.auditUnnamedRoutes,
    [],
    'these endpoints change state and have no audit action:\n' +
      app.auditUnnamedRoutes.join('\n')
  )
})
