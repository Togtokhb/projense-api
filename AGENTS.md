# Project Development Rules

## 1. Orchestration & Workflow

This repository is developed using a multi-agent workflow. The main session acts as the orchestrator unless a specific subagent is explicitly invoked.

Default flow:

`Architect → Developer → Tester → Reviewer → Security → Done`

- **Trivial changes** (typos, single-line bug fixes, obvious test updates): May be handled directly without full pipeline overhead, followed by running the relevant test file.
- **Non-trivial changes** (new endpoints, schema/DB changes, multi-file logic, auth changes): Follow the full delegation pipeline below. Do not skip a failed gate.

### Subagent Delegation Matrix

- **`architect`**: Inspect the repo and produce an implementation plan before coding. Read-only — must not modify application source code.
- **`developer`**: Implement the approved plan, write production code, and preserve existing behavior. _(If no dedicated `developer` subagent is configured, the main session fulfills this role.)_
- **`tester`**: Create/update tests and run relevant test files (`node --test`). Must not modify production code to make tests pass.
- **`reviewer`**: Audit code quality, architecture rules, and maintainability after tests pass. Read-only — must not directly fix application code.
- **`security`**: Review auth, permissions, input validation, schemas, external APIs, and sensitive data exposure. Read-only — focus on realistic vulnerabilities rather than theoretical noise.

### Failure Loops

- `tester` fails → `developer` → `tester`
- `reviewer` finds issues → `developer` → `tester` → `reviewer`
- `security` finds vulnerabilities → `developer` → `tester` → `reviewer` → `security`

---

## 2. Stack & Commands

**Layout**

- `src/routes/<name>/` — thin handlers delegating to a module. Directory names become URL prefixes under `/api` — renaming breaks public routes.

**Commands** (`yarn`)

- `node --test -r ts-node/register test/<file>.test.ts` — fast single-file test run (no build or type-check). Use during iteration.
- `yarn test` — full gate: lint, build, type-check tests, and run with coverage. Run before marking non-trivial work Done.
- `yarn openapi` — rewrites `../projense-ui/openapi.json`. Run whenever a response schema changes (use the `api-schema-change` skill).
- `yarn invite-organization` — the only valid way to create an organization (CLI commands build first and run from `dist/`).

**Test Database**: Local MongoDB at `127.0.0.1:27017` (or `TEST_MONGODB_URI`). Each test process gets an isolated DB; if MongoDB is down, tests fail with obscure errors.

**Config**: Every environment variable is declared and validated at boot in `src/plugins/config.ts` and documented in `.env.example`.

---

## 3. Core Principles

- Do not modify unrelated files or blindly rewrite existing code.
- Do not introduce abstractions unless they solve a real problem.
- Do not introduce a new library when an existing dependency already solves the problem.
- If requirements are ambiguous in a way that changes architecture or behavior, ask for clarification instead of guessing.

---

## 4. Code Quality & Error Handling

- **Comments**: Write a comment only for what the code cannot say — a security or data-integrity invariant, a deliberate decision that would break if reversed, or a quirk of an external system. Do not restate what the code does or narrate history. Keep comments to 1–3 lines (5 at most); longer decisions belong in `docs/decisions/` with a one-line pointer comment.
- **Error Handling**: Do not silently swallow errors. Handle errors at the correct layer, preserve useful context, avoid exposing sensitive information, follow existing project conventions, and avoid broad catch-alls unless justified.

---

## 5. Testing, Security & Git Discipline

- **Testing**: Cover expected behavior, important edge cases, failure behavior, and regression scenarios — avoid testing implementation details unless necessary. Follow the `run-tests` skill.
- **Security**: Never hardcode secrets, commit API keys, expose credentials, disable security checks to make tests pass, weaken authorization for convenience, or trust unvalidated user input. Treat auth and authorization changes as security-sensitive.
- **Git**: Assume the working tree may contain uncommitted user changes. Never reset, delete, or overwrite unrelated files, rewrite history, or force push. Follow the `commit` skill, commit only when asked, and never push.

---

## 6. Definition of Done & Final Report

Work is complete only when:

- implementation is complete and matches requirements
- relevant tests and `yarn test` pass
- no known critical/high review or security issues remain
- an architectural decision made or changed is recorded in `docs/decisions/` (see its README)
- changes are strictly limited to the requested scope

Report final results using the `final-report` skill: **Changed, Tested, Review, Security, Notes**.
