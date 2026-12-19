# 0004. Multi-source projects

- Status: Accepted
- Date: 2026-10-15

## Context

Teams track tasks in one system (for example AllCall PMS) and code in another (for example GitLab). A project's health and progress are computed from both.

## Decision

- A project has at most one task system (AllCall PMS, Jira, ClickUp, Planner) and at most one code system (GitLab, GitHub).
- The normalized database stays unified in the Projense core. Source MCP servers are stateless.

## Alternatives

- **A database per source.** Rejected: a figure that combines both sources would have no place to be computed.

## Consequences

- There is no rule linking a task to a merge request yet, so the two sources are compared only at project level.

## History

- 2026-10-15: agreed.
