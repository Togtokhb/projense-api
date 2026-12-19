# 0002. One organization per user

- Status: Accepted
- Date: 2026-09-09

## Context

`users` carries a global unique index on `email` (`src/modules/users/user.model.ts`), and login is `findOne({ email })`. A person therefore belongs to exactly one organization. Inviting an existing address into a second organization fails with "That address already has an account".

## Decision

Keep email globally unique. Someone working for two customers uses two addresses.

## Alternatives

- **`{ orgId, email }` unique.** Rejected and not recommended: two rows with the same address and separate passwords leave login unable to tell which organization is meant. Worse than either other option.
- **`users` (identity) + `memberships` (organization and role).** The real multi-organization design: one password, many organizations, no change to `orgId` filtering. Cost: about 10–12 files, a large part of the tests, an organization switcher in the UI and a data migration.

## Consequences

- No organization switching anywhere in the API or UI.
- Revisit, with the memberships design, when there is a real need: a consultant or manager on the hosted product who works across several organizations. Reusing one address during testing is not that need.

## History

- 2026-09-09: re-examined after an invitation collision; kept as is.
