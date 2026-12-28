import { Static, Type } from '@sinclair/typebox'
import { ROLES } from '../users/user.model'
import { LANGUAGES } from '../../shared/language'

export const LoginBody = Type.Object({
  email: Type.String({ maxLength: 200 }),
  password: Type.String({ maxLength: 200 })
}, { additionalProperties: false })
export type LoginBody = Static<typeof LoginBody>

/**
 * Response shapes double as Fastify serializers: any field not listed here —
 * `passwordHash` above all — cannot leak into a response.
 */
export const PublicUser = Type.Object({
  id: Type.String(),
  email: Type.String(),
  name: Type.String(),
  role: Type.Union(ROLES.map((role) => Type.Literal(role))),
  language: Type.Union(LANGUAGES.map((language) => Type.Literal(language))),
  organization: Type.Object({
    id: Type.String(),
    name: Type.String(),
    slug: Type.String()
  })
})
export type PublicUser = Static<typeof PublicUser>

/**
 * A signed-in session, as the caller sees it.
 *
 * The token is not here. It is set as an `HttpOnly` cookie, and a copy in the
 * body would undo the point of that: response bodies are captured by every
 * proxy that logs them, by error trackers, and by the HAR file somebody
 * exports and emails to support — each one then holding a credential that
 * works for hours.
 *
 * Nothing is lost by leaving it out. A browser sends the cookie on its own,
 * and a script can keep a cookie jar.
 */
export const SessionResponse = Type.Object({
  user: PublicUser
})
