import { test } from 'node:test'
import * as assert from 'node:assert'
import { LLM_PROVIDERS, llmProviderDefinition } from '../../../../src/modules/llms/providers/registry'

/**
 * What the adapters ask the providers for.
 *
 * These build a client rather than call one, so the settings can be read
 * without a key or a network. That matters because a setting a model refuses
 * fails the whole request, and the failure looks like a rejected key: the
 * provider validates the request body before it authenticates, so the message
 * that comes back is about the parameter and says nothing about the credential
 * the operator was actually testing.
 */
test('no adapter sets a temperature', async () => {
  for (const provider of LLM_PROVIDERS) {
    const definition = llmProviderDefinition(provider)
    const model = await definition.create({
      model: definition.defaultModel,
      apiKey: 'sk-not-a-real-key'
    }) as unknown as Record<string, unknown>

    // `claude-opus-5` and the OpenAI reasoning models refuse anything but
    // their default and fail outright. Zero bought less than it looked: these
    // APIs are not deterministic at zero either, and what makes a summary
    // trustworthy here is the check that every figure it cites matches a
    // stored measurement.
    assert.strictEqual(
      model.temperature,
      undefined,
      `${provider} sets a temperature (${String(model.temperature)})`
    )
  }
})

test('every suggested model is built the same way', async () => {
  for (const provider of LLM_PROVIDERS) {
    const definition = llmProviderDefinition(provider)

    for (const name of definition.suggestedModels) {
      const model = await definition.create({ model: name, apiKey: 'sk-not-a-real-key' }) as
        unknown as Record<string, unknown>

      // A model on this list is one an administrator is invited to choose, so
      // none of them may be built with something it will refuse.
      assert.strictEqual(model.temperature, undefined, `${provider}/${name}`)
      assert.ok(model.maxTokens, `${provider}/${name} has no token ceiling`)
    }
  }
})

test('the default model is one of the suggestions', async () => {
  for (const provider of LLM_PROVIDERS) {
    const definition = llmProviderDefinition(provider)

    assert.ok(
      definition.suggestedModels.includes(definition.defaultModel),
      `${provider} defaults to a model it does not suggest`
    )
  }
})
