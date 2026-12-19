# 0007. AI summary validation scope

- Status: Accepted
- Date: 2026-10-02

## Context

An AI summary has prose (`headline`, `summary`) and a structured list of `drivers` that each claim a metric moved from one value to another. A number the model invents must not pass as measured.

## Decision

- Every driver is checked against stored `metric_snapshots` (`validate()` in `src/modules/ai-summaries/summary.service.ts`). A driver naming an unknown metric, or a value never recorded, is dropped and the summary is marked unvalidated. Nothing is silently corrected.
- "Recorded" means exactly what the MCP tools can hand back. `to` is the latest measurement, plus the period average for a flow. `from` is any measurement in the period or the end of the window before it, plus that window's average for a flow. Nothing older than those two windows counts.
- Numbers in the prose are not checked.
- An unvalidated summary still appears in the weekly digest (`latestSummaryFor()` in `src/modules/alerts/digest.service.ts`); only a warning is logged.

## Alternatives

- **Extract and check numbers in prose.** Rejected: unreliable.
- **Forbid numbers in prose.** Rejected: makes the summary hard to read.
- **Drop unvalidated summaries from the digest.** Rejected: readers who only read the opening paragraph would get a page of tables.

## Consequences

- A wrong number in prose can reach readers. This gap is accepted and not to be re-proposed.
- How far a figure can be trusted is answered on the project page, not in the email.

## History

- 2026-10-02: prose left unchecked.
- 2026-12-18: comment on `latestSummaryFor()` corrected to state that unvalidated summaries are included on purpose.
