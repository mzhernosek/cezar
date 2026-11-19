---
name: stack-docs
description: Documentation and Markdown changes — structure, accuracy, and a light repo sanity check. Use for docs, READMEs, guides and AGENTS.md updates.
---

# Docs stack

Implement `{{task}}` as documentation. Prefer editing existing pages over inventing parallel guides.

## Boundaries

- Match the project's docs voice, headings and link style.
- Do not invent CLI flags, env vars or API fields — cite the code or mark the claim as unknown.
- Keep examples copy-pasteable; prefer `127.0.0.1` over marketing hostnames for local tools.
- Never embed secrets, tokens or private URLs.

## Quality gates (run by the `stack-docs` workflow)

1. Confirm the worktree is a git repository (`git rev-parse`).

## Definition of Done

- The reader can complete the described steps without guessing missing commands.
- Links and file paths resolve in this repo (or are clearly external).
- Acceptance criteria from the task are covered or explicitly deferred.
