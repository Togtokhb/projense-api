import { FastifyPluginAsync } from 'fastify'
import { Role } from '../../modules/users/user.model'
import {
  InvitationSentResponse,
  InviteUserBody,
  UpdateUserBody,
  ListUsersQuery,
  UserListResponse,
  UserParams,
  UserResponse
} from '../../modules/users/user.schema'
import { inviteUser, listUsers, reinviteUser, setUserStatus, updateUser } from '../../modules/users/user.service'

/**
 * Mounted at /users by autoload.
 *
 * Adding somebody to an organization is administration, so it sits above the
 * manager. Reading the list is not: a manager has to pick a project's owner
 * from somewhere, and a viewer seeing who else is in their own organization
 * gives nothing away.
 */
const users: FastifyPluginAsync = async (fastify): Promise<void> => {
  const canRead = fastify.authorize('viewer')
  const canAdminister = fastify.authorize('admin')

  /** The caller, in the shape the service's rules are written against. */
  const actor = (request: { user: { orgId: string; sub: string; role: Role } }) => ({
    orgId: request.user.orgId,
    sub: request.user.sub,
    role: request.user.role
  })

  fastify.post(
    '/',
    {
      onRequest: canAdminister,
      config: {
        audit: { action: 'user.invited', resource: 'user' },
        rateLimit: { max: 20, timeWindow: '10 minutes' }
      },
      schema: {
        tags: ['Users'],
        summary: 'Invite somebody, asking them to set their own password',
        body: InviteUserBody,
        response: { 201: InvitationSentResponse }
      }
    },
    async (request, reply) => {
      const created = await inviteUser(fastify, actor(request), request.body as InviteUserBody)
      return reply.code(201).send(created)
    }
  )

  fastify.get(
    '/',
    {
      onRequest: canRead,
      schema: {
        tags: ['Users'],
        summary: "Everybody in the caller's organization",
        querystring: ListUsersQuery,
        response: { 200: UserListResponse }
      }
    },
    async (request) => {
      return listUsers(fastify, request.user.orgId, request.query as ListUsersQuery)
    }
  )

  fastify.patch(
    '/:id',
    {
      config: { audit: { action: 'user.updated', resource: 'user' } },
      onRequest: canAdminister,
      schema: {
        tags: ['Users'],
        summary: 'Change a name or a role',
        params: UserParams,
        body: UpdateUserBody,
        response: { 200: UserResponse }
      }
    },
    async (request) => {
      return updateUser(fastify, actor(request), (request.params as UserParams).id, request.body as UpdateUserBody)
    }
  )

  fastify.post(
    '/:id/disable',
    {
      config: { audit: { action: 'user.disabled', resource: 'user' } },
      onRequest: canAdminister,
      schema: {
        tags: ['Users'],
        summary: 'Close an account; it takes effect on the next request they make',
        params: UserParams,
        response: { 200: UserResponse }
      }
    },
    async (request) => {
      return setUserStatus(fastify, actor(request), (request.params as UserParams).id, 'disabled')
    }
  )

  fastify.post(
    '/:id/enable',
    {
      config: { audit: { action: 'user.enabled', resource: 'user' } },
      onRequest: canAdminister,
      schema: {
        tags: ['Users'],
        summary: 'Reopen a closed account',
        params: UserParams,
        response: { 200: UserResponse }
      }
    },
    async (request) => {
      return setUserStatus(fastify, actor(request), (request.params as UserParams).id, 'active')
    }
  )

  fastify.post(
    '/:id/reinvite',
    {
      onRequest: canAdminister,
      config: {
        audit: { action: 'user.reinvited', resource: 'user' },
        rateLimit: { max: 10, timeWindow: '10 minutes' }
      },
      schema: {
        tags: ['Users'],
        summary: 'Send a fresh invitation, retiring the earlier link',
        params: UserParams,
        response: { 200: InvitationSentResponse }
      }
    },
    async (request) => {
      return reinviteUser(fastify, actor(request), (request.params as UserParams).id)
    }
  )
}

export default users
