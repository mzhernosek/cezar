# Fork changelog

## Unreleased

### Docs and baseline

- Documented the fork's origin, upstream baseline, and the phased implementation plan.
- Completed the third-party license compliance report (`THIRD_PARTY_NOTICES.md`) against the post-audit lockfiles and delivery surfaces; open distribution gaps are listed with closing conditions for release.
- Added README section «Based on Cezar» with upstream link, difference summary, fork authorship, and an explicit non-official disclaimer.
- Documented the fork's product scope in README and this changelog (see below), aligned with the intelligent-fork spec.
- Added Russian README (`README.ru.md`) and linked it from the English and Chinese README language switchers.
- Extended CI with feature-branch checks, GitHub Actions workflow lint, dependency license inventory and vulnerability audit. Upstream npm snapshot publication is restricted to the upstream repository.

### Security (M2)

- **Permission model (SEC-701)** — role matrix (`owner` / `developer` / `agent`), protected-ref policy (`main` / `production` / `release/*` refused for agent push and auto-merge), safe argv/ref helpers, and controller-only deploy/merge credential isolation in `buildChildEnv` (even under `CEZ_*`, passthrough and `CEZ_AGENT_ENV_FULL`).
- **Untrusted data + journal redaction (SEC-702)** — fence helpers for GitHub Issue / PR / tracker / web / test-output prose, trusted-action evaluation that never lets untrusted text change the role matrix, and journal scrubbing (reusing `#427` secret patterns) before routing-decision NDJSON append; malicious Issue mock fixtures pin §18.4.9.

### Operations (M4)

- **VPS hardening / backup / upgrade (OPS-804)** — guide for Ubuntu 22.04/24.04 (`docs/server-install/vps-hardening.md`), allowlisted `CEZ_HOME` + `.ai/cezar` backup/restore helpers, `server-deploy` upgrade recipe, and vulnerability-response playbook linked from `SECURITY.md`. Clean-env lifecycle covered by `packages/cezar/src/ops/vps-lifecycle.test.ts`.

### Product scope (this fork)

Extends upstream Cezar toward managed autonomous development. New capabilities stay **opt-in**; with them off, upstream behavior is unchanged. Rollout is tracked in [tasks/README.md](tasks/README.md).

- **Intelligent routing** — strategies `Auto` / `Economy` / `Balanced` / `Quality` / `Manual` classify the task and pick an eligible runner and model from what is actually installed, with a saved explanation of why.
- **Richer task intake** — priority, risk, acceptance criteria, dependencies and a configurable integration branch (`dev` / `develop` or project override) before the run starts.
- **PR pipeline** — feature branch → draft PR against the integration branch → CI checks + independent AI review → bounded auto-fix loop on the same branch.
- **Opt-in auto-merge to `dev`** — fail-closed gates on exact head SHA, required checks and review; never merges to production by default and never bypasses branch protection.
- **Human-controlled releases** — staging can deploy from `dev`; production needs an explicit approval of a concrete commit SHA by a trusted CI/CD path. Agents never hold production deploy credentials.
- **Honest quotas** — reported usage, observed exhaustion and estimates stay labeled; unknown remains unknown. No paid overage unless explicitly enabled.

See [CHANGELOG.md](CHANGELOG.md) for upstream history and contributor credits.
