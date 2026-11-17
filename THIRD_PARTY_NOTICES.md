# Third-party license inventory (FORK-002)

Compliance report for this fork after the FORK-008 dependency refresh.
Baseline inventory commit: [05adf75](https://github.com/open-mercato/cezar/commit/05adf75ac9400ce7a3a032217f1aadb030c8eb4f).
Reviewed against the working tree on `feature/ai-routing` (post-audit lockfiles).

The upstream Cezar copyright and full MIT grant stay in [LICENSE](LICENSE) and
[packages/cezar/LICENSE](packages/cezar/LICENSE). Retain both and any notices
carried by an upstream file. Fork authorship and modification scope live in
[NOTICE.md](NOTICE.md). Closing remaining distribution gaps before a tagged
release is tracked in [FORK-007](tasks/FORK-007.md).

## 1. Original LICENSE and NOTICE

| Artifact | Evidence | Status |
| --- | --- | --- |
| Root MIT license | [LICENSE](LICENSE) — `Copyright (c) 2026 Patryk Lewczuk` | Identical to upstream baseline `05adf75a` |
| Published package MIT license | [packages/cezar/LICENSE](packages/cezar/LICENSE) | Byte-identical to root LICENSE; included in `npm pack` |
| Fork attribution | [NOTICE.md](NOTICE.md) | Preserves upstream copyright; adds Modifications Copyright for mzhernosek |

## 2. Fonts (SIL Open Font License 1.1)

| Face | Source tree notice | Where it ships today |
| --- | --- | --- |
| Inter | [packages/web/src/assets/fonts/inter-LICENSE.txt](packages/web/src/assets/fonts/inter-LICENSE.txt), [docs/site/app/fonts/Inter-LICENSE.txt](docs/site/app/fonts/Inter-LICENSE.txt) | Cockpit + docs site source; hashed `.woff2` under `packages/cezar/web/dist/assets/` |
| JetBrains Mono | [packages/web/src/assets/fonts/jetbrains-mono-LICENSE.txt](packages/web/src/assets/fonts/jetbrains-mono-LICENSE.txt), [docs/site/app/fonts/JetBrains-Mono-LICENSE.txt](docs/site/app/fonts/JetBrains-Mono-LICENSE.txt) | Same as Inter |
| Chakra Petch | [packages/web/src/assets/fonts/chakra-petch-LICENSE.txt](packages/web/src/assets/fonts/chakra-petch-LICENSE.txt) | Cockpit wordmark face only (not in docs/site) |

Full OFL texts sit beside the fonts in source. Reserved font names in those
notices must be preserved wherever the fonts are redistributed.

## 3. Images and brand assets

| Asset class | Evidence in the checkout | Provenance note |
| --- | --- | --- |
| Cockpit / desktop mark | [packages/web/public/icon.svg](packages/web/public/icon.svg), [docs/brand/README.md](docs/brand/README.md) | Geometric construction from the brand guide; shipped as vector SVG |
| Manager mascots | [packages/web/artwork/mascots/README.md](packages/web/artwork/mascots/README.md), WebP under `packages/web/src/assets/mascots/` | Derived from the owner's Cezar reference boards via recorded ImageGen prompts; no separate third-party license file |
| Docs / marketing screenshots | under `docs/` and site content | Treat as project-owned unless a page embeds a third-party mark |

## 4. npm metadata (root workspaces)

Declared licenses from [package-lock.json](package-lock.json) (CI job
`fork-checks` writes the same inventory to `dependency-licenses.tsv`):

| Metric | Value after FORK-008 |
| --- | --- |
| Lock entries (`node_modules/*`, non-link) | 612 |
| Entries with missing `license` field | 0 |
| Dominant SPDX | MIT (487), Apache-2.0 (54), MPL-2.0 (24), ISC (18), LGPL-3.0-or-later (10), BSD-* (8), other permissive |

Copyleft-declared packages in the root lock are build/native tooling
(`lightningcss` MPL-2.0; `@img/sharp-*` LGPL/Apache combinations). They are
not runtime dependencies of `@open-mercato/cezar`.

### Published CLI runtime dependencies

Direct `dependencies` / `optionalDependencies` of
[packages/cezar/package.json](packages/cezar/package.json) and their lock
declarations:

| Package | Declared license |
| --- | --- |
| `@clack/prompts`, `@hono/node-server`, `@lydell/node-pty`, `@napi-rs/keyring`, `hono`, `proper-lockfile`, `undici`, `ws`, `zod` | MIT |
| `dotenv` | BSD-2-Clause |
| `smol-toml` | BSD-3-Clause |
| `yaml` | ISC |

Each of those installed packages carries a LICENSE (or equivalent) file next to
`package.json`. The npm tarball ships `packages/cezar/LICENSE` plus built
`dist/` and `web/dist/`; it does **not** currently pack root
`NOTICE.md` / `THIRD_PARTY_NOTICES.md` or the font `*-LICENSE.txt` files.

## 5. Docs site (`docs/site`)

| Metric | Value |
| --- | --- |
| Lock entries | 564 |
| Missing SPDX in lock | 1 — `khroma@2.1.0` |

`khroma` is a transitive docs-site dependency. Lock metadata omits SPDX; prior
inspection of the package's own license file declared MIT (Copyright
2019-present Fabio Spampinato and Andrew Maney). Reconfirm from an installed
`docs/site/node_modules/khroma` before publishing the site.

## 6. Desktop (`packages/desktop`)

| Metric | Value (`cargo metadata --locked`) |
| --- | --- |
| Crates in the graph | 470 |
| Missing crate `license` field | 1 — local `cezar-desktop@0.1.11` (`publish = false`) |
| Dominant SPDX | MIT OR Apache-2.0 family; also Unicode-3.0, MPL-2.0 (`cssparser` / `selectors` tree), dual-licensed `r-efi` (includes LGPL-2.1-or-later as one option) |

## 7. Open gaps (artifact → closing condition)

| Gap | Artifact | Closing condition |
| --- | --- | --- |
| Font OFL texts not in the built cockpit bundle | `packages/cezar/web/dist/assets/*.woff2` without sibling LICENSE | Before a tagged release that redistributes the UI, ship the three cockpit OFL texts (or a consolidated fonts notice) with the artifact — FORK-007 release notices |
| Root NOTICE / this inventory not in the npm tarball | `npm pack` of `@open-mercato/cezar` | Include `NOTICE.md` and `THIRD_PARTY_NOTICES.md` (or an equivalent notices file) in the published package files list — FORK-007 |
| Docs-site `khroma` SPDX missing | `docs/site/package-lock.json` → `node_modules/khroma@2.1.0` | Install docs deps, confirm MIT text on disk, and either record the full text in release notices or replace/upgrade so lock metadata carries SPDX |
| Separately redistributed brand / mascot images | mascot WebP / brand SVGs outside the MIT code grant | Confirm owner provenance (or replace) and state redistribution terms in the release notes before offering them as standalone downloads |
| Desktop native notices | `packages/desktop` release binaries / installers | Generate a crate license bill-of-materials from `Cargo.lock` and attach applicable texts (especially MPL-2.0) to the desktop distribution — FORK-007 |
| Root lock copyleft build tooling | `lightningcss`, `@img/sharp-*` in developer installs | No action for the MIT CLI tarball; if a future artifact vendors those binaries, attach LGPL/MPL notices and source-offer text as required |

## 8. How this inventory is kept honest

- CI (`fork-checks`) regenerates declared-license TSV from the root lockfile and
  runs `npm audit --audit-level=high` (FORK-005 / FORK-008).
- Regression pins live in `packages/cezar/src/release/third-party-notices.test.ts`
  (this report's mandatory sections, original MIT copyrights, font OFL files,
  zero unknown SPDX in the root lock).
