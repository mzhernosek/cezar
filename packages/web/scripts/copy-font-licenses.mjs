#!/usr/bin/env node
// Copy cockpit OFL texts next to the Vite build so npm pack redistributes them
// with the hashed .woff2 assets (FORK-007 / THIRD_PARTY_NOTICES gap).
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const fontsSrc = join(webRoot, 'src/assets/fonts');
const outDir = join(webRoot, '../cezar/web/dist/licenses/fonts');
const files = [
  'inter-LICENSE.txt',
  'jetbrains-mono-LICENSE.txt',
  'chakra-petch-LICENSE.txt',
];

mkdirSync(outDir, { recursive: true });
for (const name of files) {
  const from = join(fontsSrc, name);
  if (!existsSync(from)) {
    console.error(`copy-font-licenses: missing ${from}`);
    process.exit(1);
  }
  copyFileSync(from, join(outDir, name));
}
console.log(`copy-font-licenses: ${files.length} OFL texts → packages/cezar/web/dist/licenses/fonts/`);
