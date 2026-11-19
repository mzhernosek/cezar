# Third-party license inventory (FORK-002 / FORK-007)

Compliance report for this fork after the FORK-008 dependency refresh.
Baseline inventory commit: [05adf75](https://github.com/open-mercato/cezar/commit/05adf75ac9400ce7a3a032217f1aadb030c8eb4f).
Reviewed against the working tree on `feature/ai-routing` (post-audit lockfiles).
Distribution gaps listed in §7 were closed by FORK-007 (community docs + pack/notices).

The upstream Cezar copyright and full MIT grant stay in [LICENSE](LICENSE) and
[packages/cezar/LICENSE](packages/cezar/LICENSE). Retain both and any notices
carried by an upstream file. Fork authorship and modification scope live in
[NOTICE.md](NOTICE.md).

## 1. Original LICENSE and NOTICE

| Artifact | Evidence | Status |
| --- | --- | --- |
| Root MIT license | [LICENSE](LICENSE) — `Copyright (c) 2026 Patryk Lewczuk` | Identical to upstream baseline `05adf75a` |
| Published package MIT license | [packages/cezar/LICENSE](packages/cezar/LICENSE) | Byte-identical to root LICENSE; included in `npm pack` |
| Fork attribution | [NOTICE.md](NOTICE.md) | Preserves upstream copyright; adds Modifications Copyright for mzhernosek |

## 2. Fonts (SIL Open Font License 1.1)

| Face | Source tree notice | Where it ships today |
| --- | --- | --- |
| Inter | [packages/web/src/assets/fonts/inter-LICENSE.txt](packages/web/src/assets/fonts/inter-LICENSE.txt), [docs/site/app/fonts/Inter-LICENSE.txt](docs/site/app/fonts/Inter-LICENSE.txt) | Cockpit + docs site source; hashed `.woff2` under `packages/cezar/web/dist/assets/`; OFL text also at `web/dist/licenses/fonts/inter-LICENSE.txt` in the npm tarball |
| JetBrains Mono | [packages/web/src/assets/fonts/jetbrains-mono-LICENSE.txt](packages/web/src/assets/fonts/jetbrains-mono-LICENSE.txt), [docs/site/app/fonts/JetBrains-Mono-LICENSE.txt](docs/site/app/fonts/JetBrains-Mono-LICENSE.txt) | Same as Inter |
| Chakra Petch | [packages/web/src/assets/fonts/chakra-petch-LICENSE.txt](packages/web/src/assets/fonts/chakra-petch-LICENSE.txt) | Cockpit wordmark face only (not in docs/site); OFL text packed beside it |

Full OFL texts sit beside the fonts in source. Reserved font names in those
notices must be preserved wherever the fonts are redistributed.
`packages/web/scripts/copy-font-licenses.mjs` copies the three cockpit OFL files
into the Vite output on every `build:web`.

## 3. Images and brand assets

| Asset class | Evidence in the checkout | Provenance note |
| --- | --- | --- |
| Cockpit / desktop mark | [packages/web/public/icon.svg](packages/web/public/icon.svg), [docs/brand/README.md](docs/brand/README.md) | Geometric construction from the brand guide; shipped as vector SVG under the repo MIT grant for use with this software |
| Manager mascots | [packages/web/artwork/mascots/README.md](packages/web/artwork/mascots/README.md), WebP under `packages/web/src/assets/mascots/` | Derived from the owner's Cezar reference boards via recorded ImageGen prompts; project-owned; redistribute with the product and [NOTICE.md](NOTICE.md) non-official disclaimer — not as a standalone third-party asset pack without restating provenance ([docs/fork-release.md](docs/fork-release.md)) |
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
`package.json`. The npm tarball ships `packages/cezar/LICENSE`, built `dist/` and
`web/dist/`, plus copied `NOTICE.md`, `THIRD_PARTY_NOTICES.md`, `CHANGELOG.fork.md`
and the cockpit font OFL texts under `web/dist/licenses/fonts/` (FORK-007;
`scripts/sync-readme.mjs` + `check:pack`).

## 5. Docs site (`docs/site`)

| Metric | Value |
| --- | --- |
| Lock entries | 564 |
| Missing SPDX in lock | 1 — `khroma@2.1.0` |

`khroma` is a transitive docs-site dependency. Lock metadata still omits SPDX;
the package's upstream license file is **MIT** (Copyright 2019-present Fabio
Spampinato and Andrew Maney). Full text recorded below for release notices so a
docs-site publish does not depend on lockfield repair:

```text
The MIT License (MIT)

Copyright (c) 2019-present Fabio Spampinato, Andrew Maney

Permission is hereby granted, free of charge, to any person obtaining a
copy of this software and associated documentation files (the "Software"),
to deal in the Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

Source: https://github.com/fabiospampinato/khroma/blob/master/license

## 6. Desktop (`packages/desktop`)

| Metric | Value (`cargo metadata --locked`) |
| --- | --- |
| Crates in the graph | 470 |
| Missing crate `license` field | 1 — local `cezar-desktop@0.1.11` (`publish = false`) |
| Dominant SPDX | MIT OR Apache-2.0 family; also Unicode-3.0, MPL-2.0 (`cssparser` / `selectors` tree), dual-licensed `r-efi` (includes LGPL-2.1-or-later as one option) |

Full BOM (including the five MPL-2.0 crates that need the MPL text attached to
binary redistributions): [packages/desktop/THIRD_PARTY_LICENSES.md](packages/desktop/THIRD_PARTY_LICENSES.md).
Regenerate with `npx tsx scripts/desktop-license-bom.mts` before a desktop ship.

## 7. Distribution gaps (artifact → closing condition)

| Gap | Artifact | Closing condition / status |
| --- | --- | --- |
| Font OFL texts not in the built cockpit bundle | `packages/cezar/web/dist/licenses/fonts/*-LICENSE.txt` | **Closed (FORK-007)** — `copy-font-licenses.mjs` on `build:web`; `check:pack` requires the three paths |
| Root NOTICE / this inventory not in the npm tarball | `npm pack` of `@open-mercato/cezar` | **Closed (FORK-007)** — `sync-readme.mjs` copies `NOTICE.md`, `THIRD_PARTY_NOTICES.md`, `CHANGELOG.fork.md`; listed in package `files` |
| Docs-site `khroma` SPDX missing | `docs/site/package-lock.json` → `node_modules/khroma@2.1.0` | **Closed for notices (FORK-007)** — full MIT text recorded in §5; lockfield still absent until an upstream/docs lock refresh |
| Separately redistributed brand / mascot images | mascot WebP / brand SVGs outside a standalone pack | **Closed (FORK-007)** — provenance + redistribution terms in §3 and [docs/fork-release.md](docs/fork-release.md) |
| Desktop native notices | desktop release binaries / installers | **Closed (FORK-007)** — [packages/desktop/THIRD_PARTY_LICENSES.md](packages/desktop/THIRD_PARTY_LICENSES.md) + MPL list; attach with installers |
| Root lock copyleft build tooling | `lightningcss`, `@img/sharp-*` in developer installs | No action for the MIT CLI tarball; if a future artifact vendors those binaries, attach LGPL/MPL notices and source-offer text as required |

## 8. How this inventory is kept honest

- CI (`fork-checks`) regenerates declared-license TSV from the root lockfile and
  runs `npm audit --audit-level=high` (FORK-005 / FORK-008).
- Regression pins live in `packages/cezar/src/release/third-party-notices.test.ts`
  and `packages/cezar/src/release/fork-release.test.ts` (community docs, release
  notes shape, pack notice paths, desktop BOM, original MIT copyrights, font OFL
  files, zero unknown SPDX in the root lock).
- Tagged fork releases must include upstream SHA, changelog and notices —
  [docs/fork-release.md](docs/fork-release.md).
