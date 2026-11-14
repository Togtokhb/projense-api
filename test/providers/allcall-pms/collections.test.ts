import { test } from 'node:test'
import * as assert from 'node:assert'
import mongoose from 'mongoose'
import { registerModels } from '../../../src/providers/allcall-pms/models'

test('every provider keeps its records in the one collection', () => {
  // Never connected: only the names are read.
  const db = mongoose.createConnection()

  const names = Object.values(registerModels(db)).map((model) => model.collection.collectionName)

  // One for all of them, not one per provider and not one per kind: a provider
  // added should add a kind rather than a table.
  assert.deepStrictEqual([...new Set(names)], ['provider_records'])
})

test('each kind is stored and read back on its own', async () => {
  const db = await mongoose.createConnection(
    `mongodb://127.0.0.1:27017/projense_kinds_${process.pid}`
  ).asPromise()

  try {
    const models = registerModels(db)
    const scope = {
      orgId: new mongoose.Types.ObjectId(),
      projectId: new mongoose.Types.ObjectId(),
      integrationId: new mongoose.Types.ObjectId()
    }
    const seen = { firstSeenAt: new Date(), lastSeenAt: new Date(), lastChangedAt: new Date() }

    // The same external id under two kinds: AllCall numbers its phases and
    // the updates on its work separately, so both are "1" and neither is the
    // other.
    await models.Stage.create({
      ...scope,
      ...seen,
      source: { externalId: '1' },
      name: 'I үе шат',
      weightPercent: 20,
      order: 0
    })
    await models.Action.create({
      ...scope,
      ...seen,
      taskId: new mongoose.Types.ObjectId(),
      source: { externalId: '1' },
      type: 'progress_reported',
      reviewState: 'pending',
      attachments: [],
      contentHash: 'a'
    })

    assert.strictEqual(await models.Stage.countDocuments({}), 1)
    assert.strictEqual(await models.Action.countDocuments({}), 1)
    // Both rows are in the one collection; the models only ever see their own.
    assert.strictEqual(await models.Record.countDocuments({}), 2)

    const stage = await models.Stage.findOne({})
    assert.strictEqual(stage?.name, 'I үе шат')
    // The kind names its owner, so two providers may each have a phase.
    assert.strictEqual(stage?.kind, 'allcall_stage')
  } finally {
    await db.dropDatabase()
    await db.close()
  }
})
