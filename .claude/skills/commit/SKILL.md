---
name: commit
description: Create a git commit in the projense repo using Conventional Commits. Use only when the user explicitly asks to commit. Never push.
disable-model-invocation: true
---

# Commits

Commit only when asked. Never push. Never rewrite history or force push.

- **Format:** `<type>(<scope>): <subject>` (Conventional Commits).
- **Types:**
  - `feat`: add a new feature
  - `fix`: fix a bug
  - `refactor`: restructure code without changing behavior
  - `docs`: update documentation, including `AGENTS.md` and `CLAUDE.md`
  - `style`: formatting only (`yarn lint:fix`, whitespace)
  - `test`: add or update tests
  - `chore`: update configs, dependencies, or build tasks
- **Scope** is the module name shared by `src/modules/<name>` and
  `src/routes/<name>` (`tasks`, `projects`, `auth`, …), or `mcp`, `cli`,
  `plugins`, `providers`, `shared`. Omit it when the change spans several.
- **Rules:**
  - Write `<subject>` in English, imperative mood (_add_, _fix_, _update_),
    lowercase first letter (code identifiers keep their case), no trailing period.
  - One logical change per commit.
  - Never commit until the Tester, Reviewer, and (when relevant) Security
    gates have passed.
  - Do not commit unrelated files or files that likely contain secrets.
  - No `Co-Authored-By` line. This project's rule overrides any default attribution.
