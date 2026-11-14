# Project Development Rules

## 1. Project Goal

This repository is developed using a multi-agent workflow.

The default development flow is:

Architect → Developer → Tester → Reviewer → Security → Done

The main Claude Code session acts as the orchestrator unless a specific subagent is explicitly invoked.

---

## 2. Stack & Commands

**Stack**: Fastify 5 + TypeScript, started by `fastify-cli` with `@fastify/autoload`. MongoDB through Mongoose. Request and response schemas are TypeBox. The agent tooling under `src/mcp/` uses LangChain and the MCP SDK. Node 25.

**Layout**

- `src/routes/<name>/` — thin handlers that delegate to a module. Each directory becomes a URL prefix and all of them are served under `/api`, so renaming one changes a public path and breaks the interface.
- `src/modules/<name>/` — `*.service.ts`, `*.model.ts`, `*.schema.ts`.
- `src/plugins/`, `src/providers/`, `src/shared/`, `src/cli/`.

**Commands** — this repository uses `yarn`.

- `yarn dev` — watch mode.
- `yarn test` — lint, build, type-check the tests, then run them with coverage. Four steps, so it is slow.
- `node --test -r ts-node/register test/<file>.test.ts` — one test file, no build. It skips the type-check; §9 says when to run `yarn test`.
- `yarn lint` / `yarn lint:fix`
- `yarn openapi` — rewrites `../projense-ui/openapi.json`. Run it whenever a response schema changes, or the interface keeps generating types from a stale file.
- `yarn invite-organization` — the only way an organization is created.

CLI commands build first and run from `dist/`.

**Test database**: a local MongoDB at `127.0.0.1:27017`, or `TEST_MONGODB_URI` to name another server. Each process gets a database of its own. With nothing listening the tests fail for a reason the code does not show.

**Config**: every environment variable is declared and validated at boot in `src/plugins/config.ts`. The names are in `.env.example`.

---

## 3. Core Principles

### Keep changes small

Prefer small, focused changes over large rewrites.

Do not modify unrelated files.

Do not introduce abstractions unless they solve a real problem.

### Understand before changing

Before modifying code:

1. Inspect the relevant files.
2. Understand existing architecture and conventions.
3. Search for existing implementations.
4. Identify dependencies and side effects.
5. Then make the smallest appropriate change.

Never blindly rewrite existing code.

### Follow existing conventions

Prefer existing:

- naming conventions
- project structure
- libraries
- utilities
- patterns
- error handling
- testing conventions

Do not introduce a new library when an existing dependency already solves the problem.

---

## 4. Agent Responsibilities

### Architect

Responsible for:

- understanding requirements
- analyzing the existing codebase
- designing the solution
- identifying affected files
- identifying risks
- producing an implementation plan

Architect should normally NOT modify application source code.

### Developer

Responsible for:

- implementing the approved plan
- writing production code
- writing necessary tests when appropriate
- preserving existing behavior
- keeping the implementation minimal

Developer must not ignore failing tests.

### Tester

Responsible for:

- validating the implementation
- creating or updating tests
- running relevant tests
- checking edge cases
- checking regression risks

Tester may modify test files.

Tester should not modify production code to make tests pass.

Tester runs only the relevant test files; `yarn test` is the final gate (§9).

### Reviewer

Responsible for:

- reviewing implementation quality
- finding bugs
- detecting architecture violations
- detecting unnecessary complexity
- checking maintainability
- checking performance concerns

Reviewer should NOT directly fix application code.

### Security

Responsible for:

- authentication
- authorization
- input validation
- injection risks
- secrets
- sensitive data exposure
- API security
- file handling
- dependency/security risks

Security should focus on realistic vulnerabilities rather than theoretical noise.

---

## 5. Development Workflow

For non-trivial features:

1. Architect analyzes the task.
2. Developer implements the plan.
3. Tester validates the implementation.
4. Reviewer reviews the changes.
5. Security performs a security review when relevant.
6. Main agent summarizes the result.

If Tester finds a real failure:

Tester → Developer → Tester

If Reviewer finds a real issue:

Reviewer → Developer → Tester → Reviewer

If Security finds a vulnerability:

Security → Developer → Tester → Reviewer → Security

Do not skip a failed gate.

---

## 6. Requirements

Before implementing a feature, identify:

- What is being requested?
- What is explicitly NOT requested?
- Which existing behavior must remain unchanged?
- Which files/modules are likely affected?
- What are the edge cases?
- What tests prove the feature works?

If requirements are ambiguous and the ambiguity affects architecture or behavior, ask for clarification instead of guessing.

---

## 7. Code Quality

Prefer:

- readable code
- explicit behavior
- small functions
- cohesive modules
- predictable error handling
- typed interfaces where the project uses types
- existing project patterns

Avoid:

- unnecessary abstractions
- premature optimization
- duplicate implementations
- dead code
- commented-out code
- speculative features
- unrelated refactors

### Comments

Write a comment only for what the code cannot say: a security or data-integrity
invariant, a deliberate decision that would break if reversed, or a quirk of an
external system. Do not restate what the code does, and do not narrate history.

Keep it to one to three lines, five at most. A reason that needs more is a
design decision: write it in `docs/decisions/` and leave a one-line comment
pointing to it.

---

## 8. Error Handling

Do not silently swallow errors.

Errors should:

- be handled at the correct layer
- preserve useful context
- avoid exposing sensitive information
- follow existing project conventions

Do not use broad catch-all handling unless justified.

---

## 9. Testing

Every meaningful behavior change should have appropriate test coverage.

Prefer testing:

1. expected behavior
2. important edge cases
3. failure behavior
4. regression scenarios

Do not write tests that merely reproduce implementation details unless necessary.

### Running tests

- While working, run only the file that covers the change:
  `node --test -r ts-node/register test/<file>.test.ts`.
  Narrow to one test with `--test-name-pattern="<name>"`.
- After a failure, re-run only the failing file or test, never the suite.
- Run `yarn test` once, at the end, before calling the work done. Do not run
  it earlier unless asked.

### Output

- Pipe long output through a filter, e.g. `yarn test 2>&1 | tail -40`.
- Report results in one to three lines: passed and failed counts and the
  names of failing tests. Do not paste raw output or passing tests.
- If the output is cut off, re-run with a narrower scope.

### Fixing failures

- Read the first failure before changing code. Fix one failure at a time.
- Do not re-run without a change in between.
- A MongoDB connection error is the environment, not the code: check
  `127.0.0.1:27017` first.
- If the same test fails three times in a row, stop and explain what was tried.

### Writing tests

- Keep tests small and focused. No network calls, sleeps, or large fixtures
  unless the behavior requires them.
- Mock external providers (AllCall, GitLab, LLM calls). MongoDB is not mocked:
  tests use the real test database.
- Do not duplicate existing coverage.

---

## 10. Security

Never:

- hardcode secrets
- commit API keys
- expose credentials
- disable security checks just to make tests pass
- weaken authorization for convenience
- trust unvalidated user input

Treat authentication and authorization changes as security-sensitive.

---

## 11. Git Discipline

Do not:

- reset unrelated user changes
- delete unrelated files
- rewrite history
- force push
- modify unrelated code

Assume the working tree may contain user changes.

Never overwrite user work without explicit permission.

---

## 12. Definition of Done

A feature is considered done only when:

- implementation is complete
- relevant tests pass
- no known critical/high review issues remain
- security concerns are addressed when applicable
- changes are limited to the requested scope
- final behavior matches the requirement

---

## 13. Final Response

When work is complete, report:

### Changed

What was implemented.

### Tested

Which tests/checks were run and their result.

### Review

Important review findings.

### Security

Whether security review was required and its result.

### Notes

Any remaining limitations, assumptions, or follow-up work.
