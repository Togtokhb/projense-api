/**
 * Writes the API description the interface generates its types from.
 *
 *   npm run openapi                      ../projense-ui/openapi.json
 *   npm run openapi -- path/to/file      somewhere else
 *
 * Taken from the running application rather than written by hand: every route
 * already declares the schema it validates and serialises against, and those
 * are what this prints. A description maintained separately starts out true
 * and drifts.
 *
 * The interface turns this into `src/api/schema.d.ts`, so a field the server
 * adds becomes a type error there until the file is regenerated — which is the
 * point. Run this whenever a response shape changes.
 */
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

// The same loader `npm start` uses, so the command sees the configuration and
// the plugins the server does. See the note in `invite-organization.ts`.
const loader = require('fastify-cli/helper.js')

/** Where the interface keeps it. A sibling checkout, which is how it is cloned. */
const DEFAULT_OUT = join(__dirname, '..', '..', '..', 'projense-ui', 'openapi.json')

/** Four, because that is how the file already reads: a reformat would bury the change. */
const INDENT = 4

async function main (): Promise<void> {
  const out = process.argv[2] ?? DEFAULT_OUT

  // The reference is off unless an operator asks for it, and this command is
  // that ask. Set before the application is built, which is when the plugin
  // decides whether to register itself.
  process.env.DOCS_ENABLED = 'true'

  const fastify = await loader.build(
    [join(__dirname, '..', 'app.js')],
    { skipOverride: true },
    { logger: { level: 'warn' }, pluginTimeout: 30_000 }
  )

  try {
    // Asked for over the route rather than through `fastify.swagger()`: the
    // decorator belongs to the encapsulated scope the application is loaded
    // into, and is not reachable from out here.
    const response = await fastify.inject({ url: '/api/docs/json' })
    if (response.statusCode !== 200) {
      throw new Error(`The API reference answered ${response.statusCode}`)
    }

    writeFileSync(out, `${JSON.stringify(JSON.parse(response.payload), null, INDENT)}\n`)
    process.stdout.write(`Wrote ${out}\n`)
  } finally {
    await fastify.close()
  }
}

main().catch((err) => {
  process.stderr.write(`${(err as Error).stack ?? err}\n`)
  process.exit(1)
})
