import { ZodRawShape } from 'zod'
import { FastifyInstance } from 'fastify'
import { McpScope } from '../scope'

/**
 * The contract every tool implements.
 *
 * Tools are read-only by construction — there is no write path here — and each
 * returns a small, already-aggregated answer rather than raw records: an agent
 * given two hundred documents spends its attention on parsing them instead of
 * on the question.
 */
export interface ToolContext {
  scope: McpScope;
  models: FastifyInstance['models'];
  timeZone: string;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  /**
   * The arguments, declared as a Zod shape. The server turns this into the
   * JSON Schema clients see and validates calls against it, so a mistyped
   * argument is refused rather than reaching the database and coming back
   * empty — an agent reads "no data" where the truth is "wrong question".
   *
   * Deliberately carries no organization or project: the scope is fixed when
   * the server is built.
   */
  inputShape: ZodRawShape;
  run(context: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}
