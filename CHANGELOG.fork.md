# Fork changelog

## 0.20.0-fork.1 — 2026-11-29

First versioned baseline of the independent fork, based on upstream commit
`05adf75ac9400ce7a3a032217f1aadb030c8eb4f`. The fork is maintained at
[mzhernosek/cezar](https://github.com/mzhernosek/cezar).

### AI routing

- Added LLM-based task routing and a routing preview, with selectable routing agent and model.
- Discover eligible agents and models, including models for the selected Claude, Codex and Kimi accounts. Validate choices, quota state and workflow overrides before admission.
- Preserve the selected model across queue recovery, explain decisions, and fail explicitly when routing cannot produce a valid choice. Auto routing is opt-in; each decision and preview can consume model tokens.
- Kept dry-run routing on a mock path and retained manual routing.

### Documentation

- Updated the English, Russian and Chinese READMEs with fork installation and AI routing; refreshed the Russian translation.
- Pointed fork contribution, documentation-site and installation links to `mzhernosek/cezar`, retaining upstream attribution and historical references.
- Corrected the routing settings copy to reflect that Auto is not enabled by default.

### Docs and baseline

- Documented the fork's origin, upstream baseline, and the phased implementation plan.
- Community and release docs (FORK-007): `CONTRIBUTING.md`, Contributor Covenant `CODE_OF_CONDUCT.md`, fork-aware `SECURITY.md` disclosure, GitHub issue templates, `docs/fork-release.md`, and release-note helpers that require upstream SHA + changelog + notices on every tag.
- Closed third-party distribution gaps: npm pack ships `NOTICE.md` / `THIRD_PARTY_NOTICES.md` / `CHANGELOG.fork.md` and cockpit OFL texts under `web/dist/licenses/fonts/`; desktop crate BOM at `packages/desktop/THIRD_PARTY_LICENSES.md`; khroma MIT text recorded for the docs site.
- Completed the third-party license compliance report (`THIRD_PARTY_NOTICES.md`) against the post-audit lockfiles and delivery surfaces; redistribution gaps closed in FORK-007.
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

Extends upstream Cezar toward managed autonomous development. Rollout is tracked in [tasks/README.md](tasks/README.md).

- **AI routing** — an LLM chooses an eligible agent and discovered model for Auto tasks; strategy and Manual selection are available, and the decision is recorded.
- **Richer task intake** — priority, risk, acceptance criteria, dependencies and a configurable integration branch (`dev` / `develop` or project override) before the run starts.
- **PR pipeline** — feature branch → draft PR against the integration branch → CI checks + independent AI review → bounded auto-fix loop on the same branch.
- **Opt-in auto-merge to `dev`** — fail-closed gates on exact head SHA, required checks and review; never merges to production by default and never bypasses branch protection.
- **Human-controlled releases** — staging can deploy from `dev`; production needs an explicit approval of a concrete commit SHA by a trusted CI/CD path. Agents never hold production deploy credentials.
- **Honest quotas** — reported usage, observed exhaustion and estimates stay labeled; unknown remains unknown. No paid overage unless explicitly enabled.

See [CHANGELOG.md](CHANGELOG.md) for upstream history and contributor credits.
