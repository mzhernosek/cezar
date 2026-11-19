---
name: stack-frontend
description: Frontend JS/TS feature work — component conventions, lint/typecheck/test gates, and a clear Definition of Done. Use when the task targets a web UI.
---

# Frontend stack

Implement `{{task}}` in a JavaScript/TypeScript frontend. Reuse the project's components, tokens and test helpers.

## Boundaries

- Prefer existing UI primitives and styling conventions over new design systems.
- Keep accessibility: labels, keyboard reachability, and contrast already present nearby.
- Do not widen network calls or storage without the task asking for it.
- Never commit secrets, local env files, or build artifacts.

## Quality gates (run by the `stack-frontend` workflow)

1. `npm run lint` (when the script exists)
2. `npm run typecheck` (when the script exists)
3. `npm test` (when the script exists)

If `node` or `npm` is missing, stop — the workflow reports `Missing tool: …`.

## Definition of Done

- Acceptance criteria are met or blocked with a reason.
- Interactive changes have a unit or component test when the project already tests that layer.
- Lint and typecheck are clean for the files you touched.
- Mobile and keyboard paths still work for the surface you changed.
