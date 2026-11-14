import { type FastifyPluginAsync } from 'fastify'
import { Type } from '@sinclair/typebox'
import { PUBLIC } from '../shared/openapi'

// Required at runtime rather than imported, so that package.json stays outside
// the TypeScript rootDir and the build output layout is unchanged.
const { version } = require('../../package.json')

const ServiceResponse = Type.Object({
  name: Type.String(),
  version: Type.String(),
  docs: Type.String({ description: 'Where the API reference is served' })
})

const HealthResponse = Type.Object({
  status: Type.String(),
  uptime: Type.Integer({ description: 'Seconds since the process started' }),
  db: Type.String({ description: 'The database connection as the driver reports it' })
})

const root: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.get('/', {
    schema: {
      tags: ['Service'],
      summary: 'What this service is, and where its reference lives',
      ...PUBLIC,
      response: { 200: ServiceResponse }
    }
  }, async function () {
    return {
      name: 'Projense',
      version,
      docs: '/api/docs'
    }
  })

  // Here rather than in a directory of its own: one route, and it answers the
  // same question as the one above it — what this service is and whether it is
  // working. A directory would be a prefix wrapped around a single handler.
  fastify.get('/health', {
    schema: {
      tags: ['Service'],
      summary: 'Whether the process is up and can reach its database',
      // Reached by a load balancer, which holds no token.
      ...PUBLIC,
      response: { 200: HealthResponse }
    }
  }, async function () {
    return {
      status: 'ok',
      uptime: Math.floor(process.uptime()),
      db: fastify.mongoStatus()
    }
  })
}

export default root
