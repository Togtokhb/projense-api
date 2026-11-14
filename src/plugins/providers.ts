import fp from 'fastify-plugin'
import { Provider, createRuntimes } from '../providers/registry'
import { ProviderRuntime } from '../providers/types'

/**
 * Binds every provider to the database once and exposes them as
 * `fastify.providers`, keyed like the registry.
 *
 * The core reaches a provider's records only through these — a sync, a
 * disconnect, a count before a project is deleted — and never through the
 * provider's models, which are its own.
 */
export default fp(async (fastify) => {
  const runtimes = createRuntimes({ db: fastify.mongo, log: fastify.log })

  fastify.decorate('providers', runtimes)

  // Their unique indexes are what makes a sync idempotent, so they exist
  // before the application serves anything.
  await Promise.all(Object.values(runtimes).map((runtime) => runtime.ensureIndexes()))
}, { name: 'providers', dependencies: ['mongo'] })

declare module 'fastify' {
  export interface FastifyInstance {
    providers: Record<Provider, ProviderRuntime>;
  }
}
