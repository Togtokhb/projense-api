# 0010. Accepted gaps

- Status: Accepted
- Date: 2026-09-04

## Context

Some known weaknesses were examined and deliberately left as they are. Recording them stops them from being rediscovered and proposed again.

## Decision

### Missed digest window

A weekly digest is sent only on its scheduled day (`dueDigests()` matches `condition.dayOfWeek` in `src/modules/alerts/digest.service.ts`). If the server is down for that whole day, that week's digest is lost. Unlike sync's `lastRunLocalDate`, there is no catch-up. Accepted on 2026-09-04: the server is not expected to be down for a whole day.

### Project health read from two sources

`projectHealth()` (`src/modules/health/health.service.ts`) reads `status` from `Project.health` and `signals` from the latest `HealthEvaluation`. `persist()` writes them in two separate writes without a transaction. Nothing else writes `project.health`, and the two writes are milliseconds apart, so they diverge only if the process dies between them. That is rare, and the next evaluation repairs it. Accepted on 2026-10-13.

## Consequences

- Do not re-propose either fix.
- If someone reports a project page saying "healthy" while showing critical reasons, change the read to `latest?.status ?? project.health`, a one-line fix.
- If downtime of a full day becomes realistic, add catch-up to digests the way sync does.

## History

- 2026-09-04: missed digest window accepted.
- 2026-10-13: split health read accepted.
