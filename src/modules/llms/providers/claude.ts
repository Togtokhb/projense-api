import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { CreateModelOptions, LlmProviderDefinition } from './types'

const claude: LlmProviderDefinition = {
  label: 'Anthropic Claude',
  defaultModel: 'claude-sonnet-5',
  suggestedModels: ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-4-5-20251001'],

  async create (options: CreateModelOptions): Promise<BaseChatModel> {
    // Imported here rather than at module load, so a provider nobody uses is
    // never pulled into the process.
    const { ChatAnthropic } = await import('@langchain/anthropic')

    // No `temperature`. Several models refuse anything but their default and
    // fail the whole request — `claude-opus-5` among them, which is on the
    // list above. Setting it bought less than it looked: these APIs are not
    // deterministic at zero either, and what actually makes a summary
    // trustworthy here is the check that every figure it cites matches a
    // stored measurement.
    return new ChatAnthropic({
      model: options.model,
      apiKey: options.apiKey,
      // Required by this provider rather than chosen: a summary is four
      // sentences, so the ceiling is generous.
      maxTokens: 1024
    }) as unknown as BaseChatModel
  }
}

export default claude
