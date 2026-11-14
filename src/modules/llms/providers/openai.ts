import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { CreateModelOptions, LlmProviderDefinition } from './types'

const openai: LlmProviderDefinition = {
  label: 'OpenAI',
  defaultModel: 'gpt-4o',
  suggestedModels: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1'],

  async create (options: CreateModelOptions): Promise<BaseChatModel> {
    const { ChatOpenAI } = await import('@langchain/openai')

    // No `temperature`, for the same reason as the Anthropic adapter: the
    // reasoning models refuse anything but their default, and it was never
    // what made a summary trustworthy.
    return new ChatOpenAI({
      model: options.model,
      apiKey: options.apiKey,
      maxTokens: 1024
    }) as unknown as BaseChatModel
  }
}

export default openai
