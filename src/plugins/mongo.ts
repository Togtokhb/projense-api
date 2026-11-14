import fp from 'fastify-plugin'
import mongoose, { Mongoose } from 'mongoose'

/**
 * MongoDB connection, shared across the application as `fastify.mongo`.
 *
 * The application cannot serve meaningful requests without the database, so a
 * failed initial connection stops the boot instead of leaving the service up in
 * a broken state. `fastify.mongoStatus()` reports the current state afterwards,
 * which the health route exposes.
 */
export default fp(async (fastify) => {
  const connection = mongoose.createConnection(fastify.config.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000
  })

  connection.on('error', (err) => {
    fastify.log.error({ err }, 'mongodb connection error')
  })
  connection.on('connected', () => {
    fastify.log.info('mongodb connected')
  })
  connection.on('disconnected', () => {
    fastify.log.warn('mongodb disconnected')
  })

  try {
    await connection.asPromise()
  } catch (err) {
    fastify.log.error({ err }, 'could not connect to mongodb')
    await connection.close().catch(() => {})
    throw err
  }

  fastify.decorate('mongo', connection)
  fastify.decorate('mongoStatus', () => {
    // 1 === connected, see mongoose.ConnectionStates
    return connection.readyState === 1 ? 'up' : 'down'
  })

  fastify.addHook('onClose', async () => {
    await connection.close()
  })
}, { name: 'mongo', dependencies: ['config'] })

declare module 'fastify' {
  export interface FastifyInstance {
    mongo: ReturnType<Mongoose['createConnection']>;
    mongoStatus(): 'up' | 'down';
  }
}
