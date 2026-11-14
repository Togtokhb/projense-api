import { BaseChatModel } from '@langchain/core/language_models/chat_models'

export const LLM_PROVIDERS = ['claude', 'openai'] as const
export type LlmProvider = typeof LLM_PROVIDERS[number]

export interface CreateModelOptions {
  model: string;
  apiKey: string;
}

/**
 * What Projense needs to know about a model provider.
 *
 * The same shape as the source-system adapters: one file per provider, one
 * entry in the registry, and nothing elsewhere changes when another is added.
 * The layer is deliberately thin — LangChain already abstracts the models, so
 * this only maps a provider to its package, its default model and its key.
 */
export interface LlmProviderDefinition {
  label: string;
  defaultModel: string;
  /** Shown when choosing a model; not a restriction. */
  suggestedModels: string[];
  create(options: CreateModelOptions): Promise<BaseChatModel>;
}
