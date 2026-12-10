---
name: run-tests
description: Run and fix tests in the projense repo. Use when a behavior change needs tests, when running a test file or a single test, when a test fails, or before declaring work done (final yarn test gate).
---

# Running tests

## Running tests

- While working, run only the file that covers the change:
  `node --test -r ts-node/register test/<file>.test.ts`.
  Narrow to one test with `--test-name-pattern="<name>"`.
- After a failure, re-run only the failing file or test, never the suite.
- Run `yarn test` once, at the end, before calling the work done. Do not run
  it earlier unless asked.

`yarn test` runs lint, build, type-check the tests, then runs them with coverage. It is slow.
`node --test ...` skips the type-check, so it is not a substitute for `yarn test` at the end.

## Output

- Pipe long output through a filter, e.g. `yarn test 2>&1 | tail -40`.
- Report results in one to three lines: passed and failed counts and the
  names of failing tests. Do not paste raw output or passing tests.
- If the output is cut off, re-run with a narrower scope.

## Fixing failures

- Read the first failure before changing code. Fix one failure at a time.
- Do not re-run without a change in between.
- A MongoDB connection error is the environment, not the code: check
  `127.0.0.1:27017` first. `TEST_MONGODB_URI` can name another server.
- If the same test fails three times in a row, stop and explain what was tried.
- Developer must not ignore failing tests. Tester must not modify production code to make tests pass.

## Writing tests

- Keep tests small and focused. No network calls, sleeps, or large fixtures
  unless the behavior requires them.
- Mock external providers (AllCall, GitLab, LLM calls). MongoDB is not mocked:
  tests use the real test database.
- Do not duplicate existing coverage.
- Prefer testing expected behavior, important edge cases, failure behavior, and regression scenarios.
- Do not write tests that merely reproduce implementation details unless necessary.
