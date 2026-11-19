---
name: stack-python
description: Python feature work — package layout, Ruff/pytest gates, and a clear Definition of Done. Use when the task targets a Python codebase.
---

# Python stack

Implement `{{task}}` in a Python project. Follow the repo's existing package layout and tooling.

## Boundaries

- Prefer the project's declared package manager and virtualenv conventions.
- Keep public APIs stable unless the task asks for a break; add deprecations when needed.
- Do not rewrite formatting or imports outside the files you change for the task.
- Never commit secrets, `.env`, or local virtualenv trees.

## Quality gates (run by the `stack-python` workflow)

1. `ruff check .`
2. `pytest`

If `ruff` or `pytest` is missing, stop and name the missing tool — do not skip silently.

## Definition of Done

- Acceptance criteria are met or blocked with a concrete reason.
- New behavior has a pytest covering the change when the project already tests that module.
- Ruff is clean for the touched files.
- Type hints match the project's existing style when types are already in use.
