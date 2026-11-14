/**
 * Issues an invitation for a company to set up on Projense.
 *
 * The only way an organization comes into being. Deliberately a command and
 * not a route: whoever can start this process and reach the database decides
 * which companies exist, so there is no HTTP surface to attack, no
 * cross-tenant endpoint, and nothing that has to reach past the `orgId` filter
 * every other query is built on.
 *
 *   yarn invite-organization --name "Мобиком" --email ceo@mobicom.mn
 *
 * Nothing is created but the invitation itself. The organization and its first
 * administrator come into being when somebody follows the link and chooses a
 * password.
 */
import { join } from 'node:path'
import { inviteOrganization } from '../modules/organizations/organization-invitation.service'

// The same loader `yarn start` uses. Registering the application directly
// would put its plugins in an encapsulated scope, where `fastify.models` and
// the rest of the decorators are not visible from out here; this is also what
// reads `.env`, so the command sees the configuration the server does.
const loader = require('fastify-cli/helper.js')

interface Args {
  name?: string;
  email?: string;
}

function parse (argv: string[]): Args {
  const args: Args = {}

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--name') args.name = argv[++i]
    else if (flag === '--email') args.email = argv[++i]
  }

  return args
}

function usage (): never {
  process.stderr.write([
    'Issues an invitation for a company to set up on Projense.',
    '',
    '  yarn invite-organization --name "<organization>" --email <address>',
    '',
    'Nothing is created but the invitation. The organization and its first',
    'administrator are created when somebody follows the link and sets a password.',
    ''
  ].join('\n'))

  process.exit(1)
}

async function main (): Promise<void> {
  const args = parse(process.argv.slice(2))
  if (!args.name || !args.email) usage()

  // The whole application, so the invitation is written and sent by exactly
  // the code a route would have used. A command that reached into the database
  // on its own would be a second implementation to keep in step.
  const fastify = await loader.build(
    [join(__dirname, '..', 'app.js')],
    { skipOverride: true },
    { logger: { level: 'warn' }, pluginTimeout: 30_000 }
  )

  try {
    const { email } = await inviteOrganization(fastify, {
      organizationName: args.name,
      email: args.email
    })

    // The token is not printed. It is in the message, and the address is who
    // the invitation is for — an operator who can read it here could set the
    // password themselves.
    process.stdout.write(`Invitation sent to ${email} for "${args.name}". Valid for 14 days.\n`)
  } catch (err) {
    const message = (err as { message?: string }).message ?? 'The invitation could not be sent'
    process.stderr.write(`${message}\n`)
    await fastify.close()
    process.exit(1)
  }

  await fastify.close()
}

main().catch((err) => {
  process.stderr.write(`${(err as Error).stack ?? err}\n`)
  process.exit(1)
})
