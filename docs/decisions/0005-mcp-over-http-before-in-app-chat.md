# 0005. MCP over HTTP before in-app chat

- Status: Accepted
- Date: 2026-10-17

## Context

Users want to ask questions about their projects in conversation. Projense could build its own chat or expose its data to clients the user already has.

## Decision

Projense is an MCP server at `/api/mcp` (`src/routes/mcp/index.ts`) over Streamable HTTP, opened only by an MCP token. The session cookie is never read there. Each request builds its own server for the caller's organization. An in-app chat is postponed.

## Alternatives

- **In-app chat.** Postponed: large UI effort, and it would lock users into one assistant.

## Consequences

- Users can combine Projense with other MCP servers in their own client, and model cost falls on their own subscription.
- Open: OAuth 2.1 with a public deployment (for custom connectors); an organization-level stdio server is optional. When OAuth arrives, MCP tokens stay for headless use.

## History

- 2026-10-17: chosen.
- 2026-10-22: `/api/mcp` with MCP tokens implemented.
