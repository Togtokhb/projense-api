# 0009. Redact tokens in logs by parameter name

- Status: Accepted
- Date: 2026-11-14

## Context

Links that are emailed carry their proof in the path: password reset, invitation, the unsubscribe link at the bottom of a report. Fastify's default serializer logs `req.url` as it arrived, at `info`, the level the app runs at. Every such credential would otherwise be written to the application log. The audit log already refuses to store them.

## Decision

- The request serializer (`requestSerializer()` in `src/shared/log-redaction.ts`) replaces the value of every route parameter whose name contains `token` with `***`.
- The route and every other parameter stay readable. An id is what makes a log line useful, and an id is not a credential.

## Alternatives

- **A list of sensitive routes.** Rejected: it goes stale the first time a route is added, and the failure is silent: a working credential in a log file.
- **pino `redact` on the URL.** Rejected: it replaces the whole URL with `[Redacted]`, and a log that cannot say which endpoint was called is not worth keeping.

## Consequences

- A route that carries a credential must name its parameter with `token` in it, or it will be logged in clear text.

## History

- 2026-12-19: moved from the comment in `log-redaction.ts`.
