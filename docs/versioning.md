# Fork versioning and history

The first versioned baseline of this fork is **0.20.0-fork.1**. Its annotated
tag is `v0.20.0-fork.1`; the shared `0.20.0` prefix identifies the inherited
upstream development version, not an official upstream release. The upstream
baseline commit and attribution are recorded in [UPSTREAM.md](../UPSTREAM.md)
and [NOTICE.md](../NOTICE.md). Existing Git history and licenses are retained.

All four npm workspaces use the same version. The root lockfile records those
versions and their internal dependency ranges. Package names still use their
existing `@open-mercato` identifiers for compatibility; this tag does not
publish or claim an npm package. Run this fork from the [source checkout](../README.md#quick-start).

## Current release

**0.20.0-fork.2** (`v0.20.0-fork.2`, 2026-12-10) adds the project CLI and
Editor, account usage and routing updates, and corrected fork links. See
[the fork changelog](../CHANGELOG.fork.md#0200-fork2--2026-12-10) for details.

## Ongoing changes

- Start feature and fix branches from `develop`, and merge reviewed changes back
  into `develop` after the relevant checks pass.
- Add an `Unreleased` section at the top of [CHANGELOG.fork.md](../CHANGELOG.fork.md)
  for notable additions, fixes and breaking changes. Keep inherited history in
  [CHANGELOG.md](../CHANGELOG.md).
- Prepare a release by updating the workspace versions, internal ranges and
  lockfile together; turn the Unreleased section into a dated version section.
  Follow [the fork release process](fork-release.md), including its validation
  and attribution requirements.
- Merge the release commit into `main`, create an annotated version tag, and
  push the intended branches and tag. A GitHub Release or npm publication is a
  separate action.
- Keep `upstream` available as the source of the original project. Sync or
  cherry-pick its changes deliberately; do not rewrite the shared history.
