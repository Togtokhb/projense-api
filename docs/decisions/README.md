# Architecture decisions

Why the backend is built the way it is. One file per topic, edited in place when a decision changes. See [0001](0001-record-architecture-decisions.md) for the rules and [template.md](template.md) for a new one.

| #    | Decision                                                                     | Status   |
| ---- | ---------------------------------------------------------------------------- | -------- |
| 0001 | [Record architecture decisions](0001-record-architecture-decisions.md)       | Accepted |
| 0002 | [One organization per user](0002-one-organization-per-user.md)               | Accepted |
| 0003 | [Provider module architecture](0003-provider-module-architecture.md)         | Accepted |
| 0004 | [Multi-source projects](0004-multi-source-projects.md)                       | Accepted |
| 0005 | [MCP over HTTP before in-app chat](0005-mcp-over-http-before-in-app-chat.md) | Accepted |
| 0006 | [Weekly report: data, not templates](0006-weekly-report-serves-data-not-templates.md) | Accepted |
| 0007 | [AI summary validation scope](0007-ai-summary-validation-scope.md)           | Accepted |
| 0008 | [Sync lock via an atomic MongoDB update](0008-sync-lock-via-atomic-mongo-update.md) | Accepted |
| 0009 | [Redact tokens in logs by parameter name](0009-redact-tokens-by-parameter-name.md) | Accepted |
| 0010 | [Accepted gaps](0010-accepted-gaps.md)                                       | Accepted |
| 0011 | [Trust the reverse proxy by address](0011-trust-proxy-by-address.md)         | Accepted |
| 0012 | [Messages go out in the reader's language](0012-messages-in-the-readers-language.md) | Accepted |

## Adding or changing a decision

1. Copy `template.md` to the next free number. Numbers are never reused.
2. Add a row here.
3. Where the code enforces it, leave a 1–3 line comment plus `// Decision: docs/decisions/NNNN-title.md`.
4. When the decision changes, edit the same file and add a line to its History. When it no longer holds, set Status to `Retired` and say why in History.
