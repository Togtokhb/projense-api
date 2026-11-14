import { LLM_PROVIDERS, LlmProvider, LlmProviderDefinition } from './types'
import claude from './claude'
import openai from './openai'

/**
 * The providers this installation can use. Adding one means adding a file and
 * an entry here; nothing in `modules/` changes.
 */
export const LLM_REGISTRY: Record<LlmProvider, LlmProviderDefinition> = {
  claude,
  openai
}

export function llmProviderDefinition (provider: LlmProvider): LlmProviderDefinition {
  const definition = LLM_REGISTRY[provider]
  if (!definition) throw new Error(`Unsupported LLM provider: ${provider}`)
  return definition
}

export { LLM_PROVIDERS }
export type { LlmProvider, LlmProviderDefinition }
