import fp from 'fastify-plugin'
import cookie from '@fastify/cookie'
import jwt from '@fastify/jwt'
import { FastifyReply, FastifyRequest } from 'fastify'
import { ROLES, Role } from '../modules/users/user.model'

export interface TokenPayload {
  sub: string;
  orgId: string;
  role: Role;
  /**
   * When the password was last set, at the moment this token was signed.
   *
   * Compared with the stored value rather than the token's own `iat`, which
   * has only whole seconds: a reset and a token signed in the same second
   * would be indistinguishable, and a session opened seconds before a reset is
   * exactly the one a reset is meant to close. Absent, and unset on the user,
   * both read as zero, so tokens issued before this existed keep working.
   */
  pwd?: number;
  /**
   * Filled in by `authenticate` from the account it already loads, never
   * signed into the token: an address that changed would otherwise keep
   * reading as the old one until the session ran out.
   */
  email?: string;
}

/**
 * Access token verification and role checks.
 *
 * `authenticate` is a preHandler that rejects unauthenticated requests.
 * `authorize(role)` additionally requires at least the given role; roles are
 * hierarchical, so `authorize('manager')` also accepts administrators.
 */
/** The cookie the browser holds a session in. */
export const SESSION_COOKIE = 'projense_session'

export default fp(async (fastify) => {
  await fastify.register(cookie)

  fastify.register(jwt, {
    secret: fastify.config.JWT_SECRET,
    sign: { expiresIn: fastify.config.JWT_EXPIRES_IN },
    // The header is tried first, then the cookie. Two kinds of caller, one
    // check: a browser holds a cookie it cannot read, and a script sends a
    // header, and neither needs to know about the other.
    cookie: { cookieName: SESSION_COOKIE, signed: false }
  })

  /**
   * Sends a session as a cookie, and only as a cookie.
   *
   * `HttpOnly`, so a script injected into the page cannot read the token and
   * carry it away — and the token is left out of the body for the same
   * reason. A body is captured by every proxy that logs one, by error
   * trackers, and by the HAR file somebody exports and emails to support; a
   * token in there works for hours in anybody's hands.
   *
   * Used by every route that hands out a session — signing in, setting an
   * organization up, accepting an invitation, resetting a password, changing
   * one. The last of those matters most: a change makes the old token invalid,
   * so a reply that did not replace the cookie would sign the person out for
   * changing their own password.
   */
  fastify.decorateReply('sendSession', function (
    this: FastifyReply,
    session: { token: string; user: unknown }
  ) {
    return this.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      // Lax rather than Strict: a link from an email that lands on a page the
      // interface serves should find the person signed in. It still keeps the
      // cookie off cross-site POSTs, which is what a forged request would be.
      sameSite: 'lax',
      secure: fastify.config.NODE_ENV === 'production',
      path: '/',
      maxAge: sessionSeconds(fastify.config.JWT_EXPIRES_IN)
    }).send({ user: session.user })
  })

  fastify.decorateReply('clearSession', function (this: FastifyReply) {
    return this.clearCookie(SESSION_COOKIE, { path: '/' })
  })

  /**
   * Verifies the token and confirms the account behind it still stands.
   *
   * The token carries the role it was issued with and stays valid for its whole
   * lifetime, so a user who has since been disabled or demoted would otherwise
   * keep their old privileges until it expired. The check costs one indexed
   * read, and it is what makes revoking access take effect.
   */
  fastify.decorate('authenticate', async function (request: FastifyRequest, reply: FastifyReply) {
    try {
      await request.jwtVerify()
    } catch (err) {
      request.log.info({ err }, 'rejected request with invalid token')
      throw fastify.httpErrors.unauthorized('Invalid or expired token')
    }

    const user = await fastify.models.User
      .findOne({ _id: request.user.sub, orgId: request.user.orgId })
      .select('role status passwordChangedAt email')

    if (!user || user.status !== 'active') {
      throw fastify.httpErrors.unauthorized('Account is no longer active')
    }

    // A role this application does not recognise is no role at all — a value
    // left behind by a schema change, a half-run migration, or an edit to the
    // database. Refused here rather than in `authorize`, for two reasons: this
    // covers the routes that need a session but no particular role, and
    // `ROLES.indexOf` answers -1 for an unknown role, which is lower than
    // every requirement and would therefore open every route rather than none.
    if (!ROLES.includes(user.role)) {
      request.log.error(
        { userId: user._id.toHexString(), role: user.role },
        'account holds a role this application does not recognise'
      )
      throw fastify.httpErrors.unauthorized('Account is no longer active')
    }

    // A token signed before the password last changed is refused. Otherwise a
    // reset would leave whoever took the account still holding a working
    // session until it expired on its own, which is half a reset.
    if ((request.user.pwd ?? 0) !== (user.passwordChangedAt?.getTime() ?? 0)) {
      throw fastify.httpErrors.unauthorized('Please sign in again')
    }

    // The stored role wins over the one in the token, so a demotion applies at
    // once rather than when the token runs out.
    request.user.role = user.role
    // Carried for the audit log, which copies the address onto every entry so
    // that a record still names somebody after the account is gone. It comes
    // from a user this function has already loaded, so nothing is read twice;
    // it is deliberately not in the token, where it would be one more thing
    // going stale between a change and the next sign-in.
    request.user.email = user.email
  })

  fastify.decorate('authorize', function (minimumRole: Role) {
    const required = ROLES.indexOf(minimumRole)

    return async function (request: FastifyRequest, reply: FastifyReply) {
      // `authenticate` throws rather than replying, so failure stops the chain
      // here instead of depending on whether the reply has been written yet.
      await fastify.authenticate(request, reply)

      // Lower index means more privilege, see ROLES. `authenticate` has
      // already refused any role that is not in the list, so this is a
      // comparison between two known positions.
      if (ROLES.indexOf(request.user.role) > required) {
        throw fastify.httpErrors.forbidden('Insufficient role')
      }
    }
  })
}, { name: 'auth', dependencies: ['config', 'models'] })

/**
 * The cookie's lifetime, taken from the token's.
 *
 * They have to agree. A cookie that outlives its token leaves somebody looking
 * signed in while every request fails; one that dies first signs them out
 * while the token was still good.
 */
function sessionSeconds (expiresIn: string): number {
  const match = /^(\d+)([smhd])$/.exec(expiresIn.trim())
  if (!match) return 12 * 60 * 60

  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }

  return Number(match[1]) * units[match[2]]
}

declare module '@fastify/jwt' {
  export interface FastifyJWT {
    payload: TokenPayload;
    user: TokenPayload;
  }
}

declare module 'fastify' {
  export interface FastifyReply {
    sendSession(session: { token: string; user: unknown }): FastifyReply;
    clearSession(): FastifyReply;
  }

  export interface FastifyInstance {
    authenticate(request: FastifyRequest, reply: FastifyReply): Promise<unknown>;
    authorize(minimumRole: Role): (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  }
}
