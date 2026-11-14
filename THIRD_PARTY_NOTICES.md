# Third-party license inventory

Initial source review at [05adf75](https://github.com/open-mercato/cezar/commit/05adf75ac9400ce7a3a032217f1aadb030c8eb4f). The upstream Cezar copyright and full MIT grant are in [LICENSE](LICENSE) and [packages/cezar/LICENSE](packages/cezar/LICENSE). Retain both and any notices carried by an upstream file.

| Component | Evidence in the checkout | Distribution follow-up |
| --- | --- | --- |
| Inter, JetBrains Mono and Chakra Petch | SIL Open Font License 1.1 notices in [cockpit fonts](packages/web/src/assets/fonts) and [docs fonts](docs/site/app/fonts) | Verify that full font license texts accompany the fonts in each distribution, including the built UI and site. Preserve the reserved font names and notices where applicable. |
| Mascots, brand assets and screenshots | [Mascot production notes](packages/web/artwork/mascots/README.md), [brand guide](docs/brand/README.md), artwork under packages/web and docs | Verify asset-level provenance, upstream rights, and any embedded third-party marks before branding or redistributing these separately. |
| Root npm workspaces | [package-lock.json](package-lock.json) and installed package LICENSE/NOTICE files | Review the actual bundle alongside the lock inventory. Lock metadata includes MIT, Apache-2.0, ISC, BSD and components under MPL or LGPL terms. Resolve which copies and notices ship in each release. |
| Missing SPDX declaration for khroma 2.1.0 | The installed package's license file declares MIT with copyright 2019-present Fabio Spampinato and Andrew Maney | Preserve the full package license if incorporated into a distributed bundle. The lock inventory will report the absent metadata. |
| Docs and desktop dependencies | docs/site dependency lock and packages/desktop manifests and Rust lock | Generate separate inventories for these distributions before release, including native and bundled components. |

The CI inventory records declared licenses from the root lockfile, including development and platform-specific entries. The installed LICENSE/NOTICE files and the final artifact determine the notices that accompany a release. Distribution verification and notices are tracked in [FORK-002](tasks/FORK-002.md) and [FORK-007](tasks/FORK-007.md).
