# Upstream baseline

- Fork remote: [mzhernosek/cezar](https://github.com/mzhernosek/cezar) (origin).
- Upstream remote: [open-mercato/cezar](https://github.com/open-mercato/cezar) (upstream).
- Starting revision: [05adf75ac9400ce7a3a032217f1aadb030c8eb4f](https://github.com/open-mercato/cezar/commit/05adf75ac9400ce7a3a032217f1aadb030c8eb4f). Package version at that commit is development `0.20.0`. No git tag points at the starting revision.
- Nearest subsequent upstream release tag: [v0.20.0](https://github.com/open-mercato/cezar/releases/tag/v0.20.0) at [2e6b2fd53c779f03d99cb81ffe0c579a53102ae3](https://github.com/open-mercato/cezar/commit/2e6b2fd53c779f03d99cb81ffe0c579a53102ae3) (descendant of the starting revision; not the fork baseline).
- The fork's development branch is `develop`; `main` carries its release baseline. See the [fork changelog](CHANGELOG.fork.md), [versioning guide](docs/versioning.md), and [implementation plan](tasks/README.md).

## ADR · Extend the upstream run lifecycle

**Baseline.** Fork work starts from upstream SHA `05adf75ac9400ce7a3a032217f1aadb030c8eb4f` (package `0.20.0`, Node `>=20`). Audit toolchain at that cut: Node 22.23.4, npm 10.9.2, TypeScript 7.0.2, React 19.2.7, Hono 4.12.29, Zod 4.6.1. Confirmed seams and FR mapping live in the [source audit](tasks/gap-analysis.md).

**Decision.** The task composer and project-scoped Hono routes feed the existing `RunManager`. Extend that path; do not replace the workflow loader, `AgentRunner`, model catalog, account settings, worktree isolation, queue, `RunStore` or event streams. Routing and delivery state ride optional versioned metadata so old run records still parse. Keep existing run statuses and zero-config defaults. Policy evaluation stays deterministic; model output is classification input only.

**Extension points (load-bearing).**

- Run create: `createRunInputSchema` (contract) → validated `POST /runs` → `RunManager.startRun` (`workflows/run.ts`). Shared callers: CLI, automations, dispatch, Continue, recovery.
- Persistence and live UI: `runs/store.ts` (JSON index + NDJSON events / SSE replay); workspace config via merge-write under `~/.cezar`.
- Model and account choice: `core/runner-model-catalog.ts`, agent-config model settings, `workspace/agent-accounts.ts`.
- Workflows: `workflows/load.ts`, `types.ts`, `templates.ts`, `graph.ts`, `resume-fallback.ts`; compatibility baseline remains `quick-task`.
- Git / PR: `git-worktree.ts`, `workflows/landing.ts`, `server/pr.ts`, `server/forge/github.ts`.
- Cockpit: `routes/new-task.tsx`, workspace Tasks / Dashboard, Settings — project-scoped under `/api/v1/p/:projectId`.

**Evidence and privilege.** Review, CI and staging evidence bind to a commit SHA. Privileged transitions need authority and evidence independently of runner output. Keep the ordinary review gate by default. Release orchestration belongs in a separate controller with isolated credentials and human approval on an immutable SHA.

**Verification and sync.** Use the Verification commands below before treating a sync or routing change as done. Integrate upstream only through the Updating from upstream procedure; never rewrite LICENSE blobs or drop attribution.

## Updating from upstream

Automate the trial branch with `npx tsx scripts/upstream-sync.mts prepare` (FORK-006). It fetches `upstream`, opens `sync/upstream-<sha>-<date>` from the fork integration ref (`develop` by default), and merges with `git merge --no-ff` so history stays intact. A conflict leaves the merge in progress for a human — never `-X ours/theirs`, squash or rebase. After Verification on that branch, `npx tsx scripts/upstream-sync.mts promote --branch <sync-branch> --tests-passed` only prints the merge recipe; it does not auto-merge into `develop` or touch `main`.

Manual outline (same guarantees):

1. Check that the working directory is clean, fetch upstream and create a dedicated sync branch from the fork's integration ref. Review the incoming commit range, especially contract, state, runner, authentication, permissions and event changes.
2. Integrate upstream on the sync branch, resolve conflicts manually and review the resulting diff. Keep the original licenses, authorship and history. Record the new upstream SHA (and tag, if any) in this file and release notes.
3. Run the gates below. Compare the original Manual/mock path and newly enabled flows and open a scoped PR in the fork. Integration and publication go through the maintainers' normal approvals.

## Verification

Use Node 20+ and the lockfile. The initial audit used Node 22.23.4 and npm 10.9.2.

```sh
npm ci
npm run typecheck
npm run test -- packages/cezar/src/release/upstream-baseline.test.ts
npm run test -- packages/cezar/src/release/upstream-sync.test.ts
npm test
npm run test:unit
npm run build
npm run test:package
```

The [validation instructions](AGENTS.md#validation) cover the browser suite and the dry-run cockpit. For an attribution check, compare both license files against the starting revision:

```sh
git diff --exit-code 05adf75ac9400ce7a3a032217f1aadb030c8eb4f -- LICENSE packages/cezar/LICENSE
```
