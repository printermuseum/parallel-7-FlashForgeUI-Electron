#!/usr/bin/env node
/**
 * @fileoverview Writes the .blockmap files and the `<channel>-mac.yml` update manifest for the
 * macOS zips that `mac-from-linux.sh` re-zips after signing.
 *
 * electron-builder writes these itself when it builds the zips, but on Linux its zips are
 * broken (symlinks become copies) and unsigned, so the release zips are made again by hand.
 * Their blockmaps and their sha512 values in the manifest must then match the new files,
 * or electron-updater rejects the download. This uses electron-builder's own blockmap code.
 *
 * Usage: node scripts/release/mac-finalize.cjs <dir-with-zips> <version> <latest|alpha>
 */

const path = require('node:path');
const fs = require('node:fs');

const repoRoot = path.resolve(__dirname, '..', '..');

/** app-builder-lib is a transitive dependency; pnpm keeps it under node_modules/.pnpm. */
function loadBuildBlockMap() {
  const modulePath = 'app-builder-lib/out/targets/blockmap/blockmap.js';
  const resolved = require.resolve(modulePath, {
    paths: [path.join(repoRoot, 'node_modules'), path.join(repoRoot, 'node_modules', '.pnpm', 'node_modules')],
  });
  return require(resolved).buildBlockMap;
}

async function main() {
  const [dir, version, channel] = process.argv.slice(2);
  if (!dir || !version || !channel) {
    console.error('usage: mac-finalize.cjs <dir-with-zips> <version> <latest|alpha>');
    process.exit(1);
  }

  const buildBlockMap = loadBuildBlockMap();
  const zips = [`FlashForgeUI-${version}-mac.zip`, `FlashForgeUI-${version}-arm64-mac.zip`];
  const files = [];
  for (const zip of zips) {
    const zipPath = path.join(dir, zip);
    if (!fs.existsSync(zipPath)) {
      throw new Error(`missing ${zipPath}`);
    }
    const info = await buildBlockMap(zipPath, 'gzip', `${zipPath}.blockmap`);
    files.push({ url: zip, sha512: info.sha512, size: fs.statSync(zipPath).size });
  }

  const manifest = [
    `version: ${version}`,
    'files:',
    ...files.flatMap((file) => [`  - url: ${file.url}`, `    sha512: ${file.sha512}`, `    size: ${file.size}`]),
    `path: ${files[0].url}`,
    `sha512: ${files[0].sha512}`,
    `releaseDate: '${new Date().toISOString()}'`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, `${channel}-mac.yml`), manifest);
  process.stdout.write(manifest);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
