import { FastifyPluginAsync } from 'fastify'
import { Type } from '@sinclair/typebox'
import { LoginBody, PublicUser, SessionResponse } from '../../modules/auth/auth.schema'
import { currentUser, login } from '../../modules/auth/auth.service'
import { PUBLIC } from '../../shared/openapi'
import {
  AcceptInvitationBody,
  ChangePasswordBody,
  ForgotPasswordBody,
  ForgotPasswordResponse,
  InvitationResponse,
  LinkParams,
  PasswordResetResponse,
  ResetPasswordBody
} from '../../modules/users/user.schema'
import { acceptInvitation, readInvitation } from '../../modules/users/user.service'
import {
  AcceptSetupBody,
  SetupInvitationResponse
} from '../../modules/organizations/organization-invitation.schema'
import {
  acceptSetupInvitation,
  readSetupInvitation
} from '../../modules/organizations/organization-invitation.service'
import {
  changePassword,
  readPasswordReset,
  requestPasswordReset,
  resetPassword
} from '../../modules/users/password.service'

// Mounted at /auth by autoload, which derives the prefix from this directory.
const auth: FastifyPluginAsync = async (fastify): Promise<void> => {
  fastify.post('/login', {
    // Each attempt costs an argon2 hash whether the address exists or not, so
    // this limit protects the machine as much as the account.
    config: {
      audit: { action: 'auth.login', resource: 'user' },
      rateLimit: { max: 10, timeWindow: '5 minutes' }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Exchange an email and password for a token',
      ...PUBLIC,
      body: LoginBody,
      response: { 200: SessionResponse }
    }
  }, async (request, reply) => {
    return reply.sendSession(await login(fastify, request.body as LoginBody, request.audit))
  })

  // Followed by somebody who has no account to sign in with yet. The token in
  // the link is the whole proof, so both are rate limited.
  fastify.get('/invitation/:token', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
    schema: {
      tags: ['Auth'],
      summary: 'Who invited whom, for the page that asks for a password',
      ...PUBLIC,
      params: LinkParams,
      response: { 200: InvitationResponse }
    }
  }, async (request) => {
    return readInvitation(fastify, (request.params as LinkParams).token)
  })

  fastify.post('/invitation/:token', {
    config: {
      audit: { action: 'user.invitation_accepted', resource: 'user' },
      rateLimit: { max: 10, timeWindow: '10 minutes' }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Set a password and sign in',
      ...PUBLIC,
      params: LinkParams,
      body: AcceptInvitationBody,
      response: { 200: SessionResponse }
    }
  }, async (request, reply) => {
    return reply.sendSession(await acceptInvitation(
      fastify,
      (request.params as LinkParams).token,
      request.body as AcceptInvitationBody,
      request.audit
    ))
  })

  // The only way an organization comes into being. There is no route that
  // creates one: an invitation is issued by whoever can reach the server, and
  // the organization is created here, when somebody answers it.
  fastify.get('/setup/:token', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
    schema: {
      tags: ['Auth'],
      summary: 'Which organization a setup link is for',
      ...PUBLIC,
      params: LinkParams,
      response: { 200: SetupInvitationResponse }
    }
  }, async (request) => {
    return readSetupInvitation(fastify, (request.params as LinkParams).token)
  })

  fastify.post('/setup/:token', {
    config: {
      audit: { action: 'organization.created', resource: 'organization' },
      rateLimit: { max: 10, timeWindow: '10 minutes' }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Create the organization, become its administrator, and sign in',
      ...PUBLIC,
      params: LinkParams,
      body: AcceptSetupBody,
      response: { 200: SessionResponse }
    }
  }, async (request, reply) => {
    return reply.sendSession(await acceptSetupInvitation(
      fastify,
      (request.params as LinkParams).token,
      request.body as AcceptSetupBody,
      request.audit
    ))
  })

  fastify.post('/forgot-password', {
    // Tighter than login: this one sends mail to an address the caller chose,
    // so an unbounded loop is a way to have Projense deliver somebody's post.
    config: {
      audit: { action: 'auth.password_reset_requested', resource: 'user' },
      rateLimit: { max: 5, timeWindow: '15 minutes' }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Ask for a password reset link',
      description: 'The answer is the same whether or not the address has an account.',
      ...PUBLIC,
      body: ForgotPasswordBody,
      response: { 200: ForgotPasswordResponse }
    }
  }, async (request) => {
    return requestPasswordReset(fastify, (request.body as ForgotPasswordBody).email, request.audit)
  })

  fastify.get('/reset-password/:token', {
    config: { rateLimit: { max: 20, timeWindow: '10 minutes' } },
    schema: {
      tags: ['Auth'],
      summary: 'Who a reset link belongs to',
      ...PUBLIC,
      params: LinkParams,
      response: { 200: PasswordResetResponse }
    }
  }, async (request) => {
    return readPasswordReset(fastify, (request.params as LinkParams).token)
  })

  fastify.post('/reset-password/:token', {
    config: {
      audit: { action: 'auth.password_reset', resource: 'user' },
      rateLimit: { max: 10, timeWindow: '10 minutes' }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Set a new password from the link, ending every open session',
      ...PUBLIC,
      params: LinkParams,
      body: ResetPasswordBody,
      response: { 200: SessionResponse }
    }
  }, async (request, reply) => {
    return reply.sendSession(await resetPassword(
      fastify,
      (request.params as LinkParams).token,
      request.body as ResetPasswordBody,
      request.audit
    ))
  })

  fastify.post('/change-password', {
    onRequest: fastify.authenticate,
    config: {
      audit: { action: 'auth.password_changed', resource: 'user' },
      rateLimit: { max: 10, timeWindow: '10 minutes' }
    },
    schema: {
      tags: ['Auth'],
      summary: 'Change your own password, giving the current one',
      body: ChangePasswordBody,
      response: { 200: SessionResponse }
    }
  }, async (request, reply) => {
    // The old token stops working the moment the password changes, so the
    // reply has to carry its replacement — otherwise changing a password
    // signs you out.
    return reply.sendSession(
      await changePassword(fastify, request.user.sub, request.body as ChangePasswordBody)
    )
  })

  fastify.post('/logout', {
    config: { audit: { action: 'auth.logout', resource: 'user' } },
    schema: {
      tags: ['Auth'],
      summary: 'Clear the session cookie',
      description: 'The token itself stays valid until it expires; this removes ' +
        'the browser\'s copy. To end every session, change the password.',
      // Reachable without a valid token: somebody whose session has already
      // expired still wants the cookie gone.
      ...PUBLIC,
      response: { 200: Type.Object({ ok: Type.Boolean() }) }
    }
  }, async (request, reply) => {
    // Read only to say who left. The cookie goes either way, so a token that no
    // longer verifies is not an error here — it is the ordinary case of a
    // session that had already expired.
    await request.jwtVerify().catch(() => {})

    // The token carries an id and a role but no address: the address is read
    // from the account by `authenticate`, and this route deliberately does not
    // use it. Without this the record of somebody signing out names an
    // identifier, while the record of them signing in names a person.
    if (request.user?.sub) {
      const user = await fastify.models.User
        .findOne({ _id: request.user.sub, orgId: request.user.orgId })
        .select('email')

      if (user) {
        request.audit({
          actor: { kind: 'user', userId: user._id, email: user.email, role: request.user.role },
          resource: { id: user._id, name: user.email }
        })
      }
    }

    return reply.clearSession().send({ ok: true })
  })

  fastify.get('/me', {
    onRequest: fastify.authenticate,
    schema: {
      tags: ['Auth'],
      summary: 'The user the token belongs to',
      response: { 200: PublicUser }
    }
  }, async (request) => {
    return currentUser(fastify, request.user.sub)
  })
}

export default auth
