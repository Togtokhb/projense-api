# 0006. Weekly report: the server serves data, not templates

- Status: Accepted
- Date: 2026-10-18

## Context

Weekly reports are written by Claude through MCP. Every project's report template is different and cannot be predicted. Passing template files through MCP (base64, localhost) is not workable, and users should not need an extra step each week.

## Decision

- The server stores no template and assumes nothing about sections, their order, row counts or slide layout. Instructions to Claude are general rules by kind of information (work done, approvals, plan), not by report section.
- The server gives data plus a three-line general rule in the organization's server instructions. Steps and report language are left to Claude and the user.
- Reporting week = by default the previous calendar week, Monday–Sunday in `TIMEZONE`, regardless of day or hour. Plan week = the week after the reporting week, which by default is the current one. `weekOf` regenerates a past week. Both are computed in `reportWeeks()` (`src/shared/time.ts`), and nowhere else.
- "Week N" counts the Mon–Sun week containing the project's `startDate` as week 1 (`src/mcp/tools/report-period.tool.ts`).
- Status figures (progress, health) are as of the moment the report is generated (`asOf`).
- "Finished" = `resolvedAt` of the latest accepted 100% `progress_reported` action (falling back to `source.createdAt`), stamped as `completedAt` on every sync by `datestampFinished()` (`src/providers/allcall-pms/sync/core-tasks.ts`). AllCall's `finish_date` is a plan, not an actual date. `daysLate` is computed by the server.
- No `lastReport` (assignee substitution) is returned.

## Alternatives

Rejected: storing a template on the server, a `fill_report.py` script, a skill, an MCP prompt, and a guide tool.

## Consequences

- A new report requirement is met by adding data through a tool, never by putting a template or instructions on the server.
- A task that reaches Completed without an accepted 100% report gets no `completedAt`. That only happened in the old AllCall 1.x, so no other source of the date is added, and `completedVia` is not needed.

## History

- 2026-10-18 – 2026-10-22: decided.
- 2026-11-15: instructions decoupled from any one template; only general rules remain.
