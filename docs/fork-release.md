# Fork release process

How this fork cuts a **tagged** release that stays honest about upstream origin,
changelog, and third-party notices (FORK-007). Upstream’s own npm release lines
remain documented in [publishing.md](publishing.md); this page is the fork-specific
checklist.

## What every fork tag must contain

A GitHub Release (or annotated tag message) for this fork **must** include:

1. **Upstream SHA** — the baseline recorded in [UPSTREAM.md](../UPSTREAM.md)
   (currently `05adf75ac9400ce7a3a032217f1aadb030c8eb4f`), plus the nearest upstream
   tag note when useful.
2. **Changelog** — the relevant section of [CHANGELOG.fork.md](../CHANGELOG.fork.md)
   (and a pointer to upstream [CHANGELOG.md](../CHANGELOG.md) for inherited history).
3. **Notices** — links or attached copies of [NOTICE.md](../NOTICE.md),
   [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md), [LICENSE](../LICENSE), and
   (for desktop artifacts) [packages/desktop/THIRD_PARTY_LICENSES.md](../packages/desktop/THIRD_PARTY_LICENSES.md).

Generate the body locally (pure helper, no network):

```bash
npx tsx scripts/fork-release-notes.mts --version 0.20.0-fork.1
```

The printed markdown is what you paste into the GitHub Release. The same shape is
pinned by `packages/cezar/src/release/fork-release.test.ts`.

## Pre-tag checklist

1. Working tree clean; on the intended release commit.
2. `npm run typecheck`, targeted new tests, then full gate when preparing a public tag
   (`npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`).
3. Confirm the npm tarball would ship notices and font OFL texts:
   `npm run build` (runs `check:pack`). Pack must include `NOTICE.md`,
   `THIRD_PARTY_NOTICES.md`, `CHANGELOG.fork.md`, and
   `web/dist/licenses/fonts/*-LICENSE.txt`.
4. Refresh the desktop crate BOM before a desktop installer ship:
   `npx tsx scripts/desktop-license-bom.mts`.
5. Bump SemVer for the fork line (keep compatibility notes in CHANGELOG.fork.md).
   Prefer a clear fork identifier in release titles (for example `v0.20.0-fork.1`)
   so the tag is never confused with an official upstream release.

## Tagging

```bash
git tag -a "v0.20.0-fork.1" -F /tmp/fork-release-notes.md
# push only when intentionally publishing — never from an agent task that forbids push
```

Create the GitHub Release from that tag with the same body. Attach
`THIRD_PARTY_NOTICES.md` / desktop BOM when the release redistributes binaries.

## Brand and mascot assets

Cockpit marks and manager mascots are project-owned (geometry / ImageGen from the
owner’s reference boards — see `docs/brand/` and `packages/web/artwork/mascots/`).
They ship under the same MIT grant as the repository for use **with this software**.
Do not offer them as a standalone third-party asset pack without restating that
provenance and the non-official-fork disclaimer from [NOTICE.md](../NOTICE.md).

## Sync with upstream before a release

If upstream moved, run the FORK-006 sync procedure in [UPSTREAM.md](../UPSTREAM.md),
update the baseline SHA in that file, then regenerate release notes so the tag body
names the new SHA.
