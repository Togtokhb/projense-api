# 0008. Sync lock via an atomic MongoDB update

- Status: Accepted
- Date: 2026-11-14

## Context

A provider reads what is already stored before deciding what is new or missing. Two overlapping runs on one connection disagree: both call the same record new, and a run that fetched a short list marks records the other just refreshed as missing.

## Decision

- A run claims the connection by setting `Integration.syncingSince` in a single `findOneAndUpdate` (`claimSync()` in `src/modules/integrations/sync/lock.service.ts`). MongoDB applies it atomically, so of two racing callers one wins.
- A claim older than 30 minutes is treated as abandoned by a crashed process and can be taken over.
- The claim's timestamp is the proof of holding it. `releaseSync()` unsets the field only if it still holds that timestamp.

## Alternatives

- **An external lock service (Redis and the like).** Rejected: a new dependency for something one document update already guarantees.

## Consequences

- Releasing without the timestamp check would let a run that lost its claim to a stale takeover unlock the connection for the run that took it over, so a third run could start beside the second: the same overlap the lock exists to prevent.
- A real sync must finish well within 30 minutes. If one ever does not, the stale window must grow.

## History

- 2026-12-19: moved from the comment in `lock.service.ts`.
