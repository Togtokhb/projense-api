import { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, BaseMessage } from '@langchain/core/messages'
import { ChatResult } from '@langchain/core/outputs'

export interface ToolTurn {
  /** Tools to call this turn, by name. */
  calls: { name: string; args?: Record<string, unknown> }[];
}

export interface FinalTurn {
  /** The structured answer to submit, ending the run. */
  final: Record<string, unknown>;
}

export type Turn = ToolTurn | FinalTurn

/**
 * A chat model that answers from a script instead of over the network.
 *
 * The summary path — tool discovery, tool calls, the structured answer and the
 * check against stored measurements — has to be testable without an API key,
 * and the interesting cases are the dishonest ones: a model that cites a metric
 * nobody measured, or a number nobody recorded.
 */
export class ScriptedChatModel extends BaseChatModel {
  /** Names of the tools the agent offered, in bind order. */
  boundToolNames: string[] = []
  /** Every message list the model was asked with, for asserting on prompts. */
  readonly invocations: BaseMessage[][] = []

  private turn = 0

  constructor (private readonly script: Turn[]) {
    super({})
  }

  _llmType (): string {
    return 'scripted'
  }

  bindTools (tools: unknown[]): this {
    this.boundToolNames = (tools as { name?: string; function?: { name?: string } }[])
      .map((tool) => tool.name ?? tool.function?.name ?? '')
    return this
  }

  async _generate (messages: BaseMessage[]): Promise<ChatResult> {
    this.invocations.push(messages)
    const step = this.script[this.turn]
    this.turn++

    if (!step) {
      return { generations: [{ text: '', message: new AIMessage({ content: 'no more script' }) }] }
    }

    const calls = 'final' in step
      // The agent adds its own tool for the structured answer, so it is found
      // by being the one that is not a project tool rather than by its name,
      // which is an internal detail.
      ? [{ name: this.structuredToolName(), args: step.final }]
      : step.calls.map((call) => ({ name: call.name, args: call.args ?? {} }))

    return {
      generations: [{
        text: '',
        message: new AIMessage({
          content: '',
          tool_calls: calls.map((call, index) => ({
            id: `call-${this.turn}-${index}`,
            name: call.name,
            args: call.args
          }))
        })
      }]
    }
  }

  private structuredToolName (): string {
    const known = new Set([
      'get_project_overview', 'list_insights',
      'compare_periods', 'get_metric_series', 'list_pending_approvals',
      'list_tasks', 'list_stages'
    ])
    return this.boundToolNames.find((name) => !known.has(name)) ?? this.boundToolNames.at(-1) ?? 'extract'
  }
}
