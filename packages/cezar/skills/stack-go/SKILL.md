---
name: stack-go
description: Go feature work — module conventions, gofmt/vet/test gates, and a clear Definition of Done. Use when the task targets a Go codebase.
---

# Go stack

Implement `{{task}}` in a Go module. Keep packages small and match existing error-handling style.

## Boundaries

- Stay within the module path and packages the task names.
- Prefer standard library patterns already used in the repo over new frameworks.
- Do not `go get` unrelated dependencies to "clean up" the module.
- Never commit secrets or machine-local paths.

## Quality gates (run by the `stack-go` workflow)

1. `gofmt` (no unformatted files)
2. `go vet ./...`
3. `go test ./...`

If `go` is missing, stop and say so — the workflow will fail with `Missing tool: go`.

## Definition of Done

- Acceptance criteria are met or blocked with a reason.
- New behavior has a table-driven test when neighboring code is tested that way.
- `gofmt`, `go vet` and `go test` are clean for the packages you touched.
