# 0003. Provider module architecture

- Status: Accepted
- Date: 2026-11-14

## Context

Providers differ: Jira has no progress percentage, ClickUp has custom statuses, AllCall has approvals. Forcing those differences into one shared model fails. Work itself, however, is a shared concept: a provider-side copy of each task next to the core one produced two hashes and two `lastChangedAt` values for the same work.

## Decision

- All work lives in the core `tasks` collection. Providers keep no copy of it.
- Provider-specific data (stages, actions) lives in the shared `provider_records` collection (`src/providers/record.model.ts`), with `discriminatorKey: 'kind'`. The kind names its owner (`allcall_stage`, `allcall_action`, later `jira_sprint`), and each discriminator declares its own indexes.
- The contract between core and providers is `metric_snapshots`. Provider-specific logic is not added to core, and providers do not read each other's records.
- A metric a provider does not declare is not written as 0.

## Alternatives

- **Per-provider task collections.** Replaced on 2026-11-14 for the duplication described above.
- **A common model covering every provider's fields.** Rejected: it would either lose provider detail or fill the core with fields most providers lack.

## Consequences

- Writing an undeclared metric as 0 produced a false "all is well"; omitting it is deliberate.
- Pitfall: a discriminator does not add `kind` to `aggregate()`. Pipelines must match on it by hand (see `visibleActions()`).
- No automated boundary test enforces that core never reads provider collections. This was judged not worth it.

## History

- 2026-11-14: tasks merged into core; provider data moved to `provider_records`.
