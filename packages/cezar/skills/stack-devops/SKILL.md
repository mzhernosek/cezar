---
name: stack-devops
description: DevOps, Docker and CI changes — compose/CI hygiene, least privilege, and a clear Definition of Done. Use for pipelines, containers and deploy config.
---

# DevOps stack

Implement `{{task}}` in CI, Docker or deploy configuration. Prefer small, reversible edits.

## Boundaries

- Do not broaden production credentials or privileged mounts without an explicit ask.
- Prefer the project's existing CI system and image base over introducing a second toolchain.
- Keep secrets in the secret store / CI secrets — never hard-code them in YAML.
- Avoid destructive defaults (`--force`, wipe volumes) unless the task requires them and names the risk.

## Quality gates (run by the `stack-devops` workflow)

1. `docker` on PATH
2. `docker compose config` when a compose file is present

If Docker is missing, the workflow fails with `Missing tool: docker`.

## Definition of Done

- Acceptance criteria are met or blocked with a reason.
- Compose/CI config validates; services and jobs the task touched still make sense in isolation.
- No secrets or host-absolute paths landed in the diff.
- Rollback or disable path is obvious (flag, profile, or revert of the same file).
