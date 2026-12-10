---
name: api-schema-change
description: Checklist for changing a route's request or response schema in the projense backend. Use when editing a *.schema.ts (TypeBox) or a response shape under src/routes/ or src/modules/, so the public API and the generated OpenAPI file stay in sync.
---

# API schema change

1. Keep route directory names unchanged. Each `src/routes/<name>/` directory is a public URL prefix under `/api`; renaming it breaks the interface.
2. Keep handlers thin: they delegate to `src/modules/<name>/*.service.ts`. Request and response schemas are TypeBox in `*.schema.ts`.
3. Validate all user input through the schema. Do not trust unvalidated input.
4. After any response schema change, run `yarn openapi`. It rewrites `../projense-ui/openapi.json`. Otherwise the interface keeps generating types from a stale file.
5. Run the relevant test file with `node --test -r ts-node/register test/<file>.test.ts`. Run `yarn test` only at the final gate (see the run-tests skill).
