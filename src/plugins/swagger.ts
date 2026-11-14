import fp from 'fastify-plugin'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import { ErrorResponse, TAGS } from '../shared/openapi'

/**
 * Serves the API reference at /docs, built from the schemas the routes already
 * declare.
 *
 * Nothing is written twice: every route validates its input and serialises its
 * output against a schema, and those are what the reference is made of. A
 * reference kept separately would start out true and drift.
 *
 * Registered as a plugin rather than a route because `@fastify/swagger` has to
 * see a route being registered in order to document it, and the plugins are
 * loaded before the routes.
 */
export default fp(async (fastify) => {
  if (!fastify.config.DOCS_ENABLED) {
    fastify.log.info('API reference disabled')
    return
  }

  await fastify.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Projense',
        description: [
          'Projense reads the systems a team already works in and answers one',
          'question: is this project going to be finished on time, and if not,',
          'what is in the way.',
          '',
          'Every response is described by the same schema the server validates',
          'against, so what is written here is what the server does.'
        ].join(' '),
        version: '1.0.0'
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
            description: 'The token returned by /auth/login or /auth/register'
          }
        }
      },
      // Everything needs a token unless it says otherwise. Stated once, so a
      // route added later is documented as protected by default: the mistake
      // that direction is a reference that asks for a token it did not need,
      // rather than one that advertises a protected route as open.
      security: [{ bearerAuth: [] }],
      tags: TAGS.map((tag) => ({ ...tag }))
    }
  })

  fastify.addSchema(ErrorResponse)

  await fastify.register(swaggerUi, {
    // Under /api like everything else the server owns, so the interface keeps
    // the paths a person types.
    routePrefix: '/api/docs',
    uiConfig: {
      // Grouped the way the code is, and closed on arrival: the list of groups
      // is the map, and thirty expanded routes is not.
      docExpansion: 'list',
      deepLinking: true
    },
    staticCSP: true
  })
}, { name: 'swagger', dependencies: ['config'] })
