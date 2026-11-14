import { Static, Type } from '@sinclair/typebox'

/** What the page behind a setup link may show before anybody signs in. */
export const SetupInvitationResponse = Type.Object({
  organizationName: Type.String(),
  email: Type.String()
})

/**
 * The organization's name and the address are fixed in the invitation, so
 * neither is asked for here. Whoever issued it knew the company and the
 * address, and often not who would answer — so the name is this person's own.
 */
export const AcceptSetupBody = Type.Object({
  name: Type.String({ minLength: 2, maxLength: 120 }),
  password: Type.String({ minLength: 12, maxLength: 200 })
}, { additionalProperties: false })
export type AcceptSetupBody = Static<typeof AcceptSetupBody>
