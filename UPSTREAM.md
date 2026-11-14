# Upstream baseline

- Fork remote: [mzhernosek/cezar](https://github.com/mzhernosek/cezar) (origin).
- Upstream remote: [open-mercato/cezar](https://github.com/open-mercato/cezar) (upstream).
- Starting revision: [05adf75ac9400ce7a3a032217f1aadb030c8eb4f](https://github.com/open-mercato/cezar/commit/05adf75ac9400ce7a3a032217f1aadb030c8eb4f), development version 0.20.0. The starting revision has no local tag.
- Fork development for the routing initiative is on feature/ai-routing. See the [fork changelog](CHANGELOG.fork.md) and [implementation plan](tasks/README.md).

## ADR · Extend the upstream run lifecycle

The task composer and project-scoped Hono routes feed the existing RunManager. Extend that path, keeping the workflow loader, AgentRunner, model catalog, account settings, worktree isolation, queue, RunStore and event streams. Use optional versioned metadata for routing and preserve existing run statuses and defaults. Keep policy evaluation deterministic and use model output only as classification input. Details and confirmed seams are in the [source audit](tasks/gap-analysis.md).

Review, CI and staging evidence will bind to a commit SHA. Privileged state transitions require authority and evidence independently of runner output. Preserve the ordinary review gate by default. Release orchestration belongs in a separate controller with isolated credentials and human approval on an immutable SHA.

## Updating from upstream

1. Check that the working directory is clean, fetch upstream and create a dedicated sync branch from the fork's integration ref. Review the incoming commit range, especially contract, state, runner, authentication, permissions and event changes.
2. Integrate upstream on the sync branch, resolve conflicts manually and review the resulting diff. Keep the original licenses, authorship and history. Record the new upstream SHA and release notes.
3. Run the gates below. Compare the original Manual/mock path and newly enabled flows and open a scoped PR in the fork. Integration and publication go through the maintainers' normal approvals.

## Verification

Use Node 20+ and the lockfile. The initial audit used Node 22.23.4 and npm 10.9.2.

```sh
npm ci
npm run typecheck
npm test
npm run test:unit
npm run build
npm run test:package
```

The [validation instructions](AGENTS.md#validation) cover the browser suite and the dry-run cockpit. For an attribution check, compare both license files against the starting revision:

```sh
git diff --exit-code 05adf75ac9400ce7a3a032217f1aadb030c8eb4f -- LICENSE packages/cezar/LICENSE
```
