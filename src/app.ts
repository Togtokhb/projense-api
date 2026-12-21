import { join } from 'node:path'
import AutoLoad, { AutoloadPluginOptions } from '@fastify/autoload'
import { FastifyPluginAsync, FastifyServerOptions } from 'fastify'
import { requestSerializer } from './shared/log-redaction'
import { trustProxyFrom } from './shared/trust-proxy'

export interface AppOptions extends FastifyServerOptions, Partial<AutoloadPluginOptions> {

}
// Enabled with --options on the fastify CLI (see package.json).
const options: AppOptions = {
  // A server option, so it is read here rather than from the validated config.
  // A malformed list stops the boot. Decision: docs/decisions/0011-trust-proxy-by-address.md
  trustProxy: trustProxyFrom(process.env.TRUST_PROXY),
  /**
   * How long a plugin has to start before boot is abandoned.
   *
   * Fastify's default is ten seconds, which this application can exceed for
   * ordinary reasons: it loads LangChain and the MCP SDK, and it creates the
   * indexes of every model against a database that may be cold or remote.
   * Failing there turns a slow start into a crash loop, which is a worse
   * outcome than a start that takes half a minute.
   */
  pluginTimeout: 30_000,
  /**
   * Set here rather than in a plugin, because the logger is built when the
   * server is — before any plugin has been registered. `fastify start
   * --options` deep-merges this over what the CLI passes, so `-l info` keeps
   * deciding the level and this decides the shape.
   */
  logger: {
    serializers: {
      req: requestSerializer
    }
  }
}

const app: FastifyPluginAsync<AppOptions> = async (
  fastify,
  opts
): Promise<void> => {
  // Support plugins that are reused across the application. Order between them
  // is resolved through their declared dependencies.
  await fastify.register(AutoLoad, {
    dir: join(__dirname, 'plugins'),
    options: opts
  })

  // Routes. Each directory under routes/ becomes a URL prefix; the route files
  // stay thin and delegate to the matching module under modules/.
  //
  // All of it under /api, so the interface can own the paths people type and
  // the ones that arrive in email. The two are served from the same host — a
  // reverse proxy in production, Vite's proxy in development — which is what
  // lets the session cookie be first-party and keeps CORS out of the picture.
  await fastify.register(AutoLoad, {
    dir: join(__dirname, 'routes'),
    // Autoload hands `options` to every plugin it registers, and Fastify reads
    // `prefix` from those — a top-level prefix here would be ignored.
    options: { ...opts, prefix: '/api' }
  })
}

export default app
export { app, options }
