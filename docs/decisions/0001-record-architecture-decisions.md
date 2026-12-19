# 0001. Record architecture decisions

- Status: Accepted
- Date: 2026-12-19

## Context

Decisions lived in three places: long comments in the source (over 260 blocks longer than five lines), a thin git history that starts at a squashed initial commit, and notes outside the repository that the team could not see. AGENTS.md already pointed at `docs/decisions/`, but the folder did not exist.

## Decision

Architecture decisions are kept in `docs/decisions/`, one file per topic, using `template.md`.

- A decision that changes is edited in place: update Decision and Consequences and add a line to History. Git keeps the earlier text.
- Status is `Proposed`, `Accepted` or `Retired`. A retired decision stays, with the reason in History.
- Code keeps a 1–3 line comment for the invariant it enforces, plus `// Decision: docs/decisions/NNNN-title.md`.
- Write one when reversing the choice would break something, when a comment would exceed five lines (AGENTS.md §4), or when something is deliberately left undone.

## Alternatives

- **Immutable ADRs, superseded by new ones.** Rejected: git already keeps history, and a chain of superseded files costs readers (people and agents) more files and tokens to reach the current answer.
- **Long comments only.** Rejected: they are invisible outside the file and cannot hold decisions that span modules.

## Consequences

- Existing long comments are moved here only when the code they sit on is touched, not in one sweep.
- The architect proposes an ADR draft when a plan makes an architectural choice; the developer writes it.

## History

- 2026-12-19: created; in-place editing chosen over supersede chains.
