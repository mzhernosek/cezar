# Contributing

Thank you for helping improve this fork of [Cezar](https://github.com/open-mercato/cezar).
This repository is an independent, modified fork maintained at
[mzhernosek/cezar](https://github.com/mzhernosek/cezar). It is **not** an official
release of the upstream project.

Please also read the [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you
agree to uphold it.

## Where to start

1. Prefer a small, scoped change that extends existing seams (see [UPSTREAM.md](UPSTREAM.md)
   and [AGENTS.md](AGENTS.md)) rather than replacing working core paths.
2. Open an issue with one of the [issue templates](.github/ISSUE_TEMPLATE/) before a large
   change, or reference an existing task card under `tasks/`.
3. Target a feature branch off the fork's working branch (currently `feature/ai-routing`
   for the routing initiative). Do not push to `main` or rewrite release tags.

## Local setup

```bash
git clone --branch feature/ai-routing https://github.com/mzhernosek/cezar.git
cd cezar
npm ci
npm run dev
```

Validation before a PR (from [AGENTS.md](AGENTS.md)):

```bash
npm run typecheck
npm test
npm run test:unit
npm run build
npm run test:package
```

For cockpit UI changes, also exercise the flow under `CEZ_DRY_RUN=1`.

## Pull requests

- Keep the original MIT [LICENSE](LICENSE) and copyright notices intact. Do not replace
  upstream authorship.
- Describe **why** the change is needed; link the issue or task card.
- Add or update tests for new behavior. Prefer regression tests that fail without the fix.
- Do not commit secrets, private customer data, API tokens, or screenshots that contain them.
- Follow [CODE_REVIEW.md](CODE_REVIEW.md) and the PR template checklist (including backport
  decisions when fixing a bug that exists on a release line).

## License of your contribution

Contributions are offered under the same MIT terms as this repository
([LICENSE](LICENSE)), with copyright retained by you for your original work and the
upstream copyright of Patryk Lewczuk preserved for inherited code. Opening a pull request
means you can license your contribution under MIT and that you have the right to do so.

If you include third-party code, assets, or AI-generated snippets:

- state the source and license in the PR description,
- keep required notices next to the material (or in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)),
- do not paste code whose license is incompatible with MIT redistribution,
- treat model output as untrusted for licensing — verify provenance before committing it.

## Security

Do **not** file public issues for vulnerabilities. Follow [SECURITY.md](SECURITY.md).

## Upstream vs this fork

- Bug fixes that also belong upstream: prefer contributing to
  [open-mercato/cezar](https://github.com/open-mercato/cezar) when the change is not
  fork-specific, then sync via [UPSTREAM.md](UPSTREAM.md).
- Fork-only work (routing, release control, community docs here): keep it scoped and
  documented in [CHANGELOG.fork.md](CHANGELOG.fork.md).

## Release notes

Tagged fork releases must record the upstream baseline SHA, the fork changelog, and
license notices. See [docs/fork-release.md](docs/fork-release.md).
