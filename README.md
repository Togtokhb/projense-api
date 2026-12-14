# Projense

Project intelligence and notification platform.

Projense sits on top of existing project management and source-control systems
(Jira, ClickUp, GitHub, GitLab, Bitbucket, custom APIs), normalizes their data,
derives project health and KPIs, and delivers concise notifications and reports.

    Connect → Collect → Understand → Detect → Notify

## Stack

- **API** — Fastify 5 + TypeScript
- **Database** — MongoDB (Mongoose)
- **AI layer** — LangChain agent over a Projense MCP server (read-only tools)

## Getting started

```bash
cp .env.example .env    # set MONGODB_URI
yarn install
yarn dev
```

The API starts on `http://localhost:3000`. `GET /health` reports service and
database status.

## Scripts

| Command      | Description                                     |
| ------------ | ----------------------------------------------- |
| `yarn dev`   | Start in watch mode                             |
| `yarn start` | Build and start in production mode              |
| `yarn test`  | Type-check and run the test suite with coverage |

## Configuration

All configuration comes from environment variables, validated at boot
(`src/plugins/config.ts`). See `.env.example`.

| Variable      | Required | Default       |
| ------------- | -------- | ------------- |
| `MONGODB_URI` | yes      | —             |
| `NODE_ENV`    | no       | `development` |
| `PORT`        | no       | `3000`        |
| `LOG_LEVEL`   | no       | `info`        |
