#!/usr/bin/env bash
# Builds the macOS release zips (x64 + arm64) on Linux or WSL.
#
# electron-builder cannot sign on Linux, and the mac zip it writes there replaces the app's
# symlinks with copies (a broken bundle of about 340 MB). So this script:
#   1. lets electron-builder produce the app bundles (dist/mac, dist/mac-arm64),
#   2. copies each bundle and signs it ad-hoc with rcodesign,
#   3. checks that every Mach-O file carries an ad-hoc signature,
#   4. zips each bundle again with its symlinks kept,
#   5. writes the blockmaps and the <channel>-mac.yml manifest (mac-finalize.cjs).
#
# The release files land in dist/mac-release/. The zips and the mac yml that electron-builder
# leaves in dist/ are deleted, so they cannot be uploaded by mistake.
#
# Needs: rcodesign (apple-codesign), zip, file. Run `pnpm run build` (or build:linux) first;
# the script builds the app itself when out/ is missing.
set -euo pipefail

cd "$(dirname "$0")/../.."

for tool in rcodesign zip file; do
  command -v "$tool" >/dev/null || { echo "missing tool: $tool" >&2; exit 1; }
done

VERSION=$(node -p "require('./package.json').version")
case "$VERSION" in
  *-*) CHANNEL=$(echo "$VERSION" | sed -E 's/^[^-]+-([A-Za-z]+).*/\1/' | tr '[:upper:]' '[:lower:]') ;;
  *) CHANNEL=latest ;;
esac
OUT=dist/mac-release

echo "macOS release build: version $VERSION, channel $CHANNEL"

if [ ! -d out/main ]; then
  pnpm run build
fi

pnpm exec electron-builder --mac zip --x64 --arm64 --publish never --config electron-builder-config.cjs

# The Linux-built zips and their manifest are broken: never ship them.
rm -f dist/FlashForgeUI-"$VERSION"*-mac.zip dist/FlashForgeUI-"$VERSION"*-mac.zip.blockmap dist/"$CHANNEL"-mac.yml

rm -rf "$OUT"
mkdir -p "$OUT"

for arch in mac mac-arm64; do
  work="$OUT/$arch"
  mkdir -p "$work"
  cp -a "dist/$arch/FlashForgeUI.app" "$work/"
  rcodesign sign "$work/FlashForgeUI.app" >/dev/null

  # `rcodesign verify` is unreliable for ad-hoc signatures; read each signature instead.
  total=0
  unsigned=0
  while IFS= read -r -d '' candidate; do
    if file -b "$candidate" | grep -q 'Mach-O'; then
      total=$((total + 1))
      if ! rcodesign print-signature-info "$candidate" 2>/dev/null | grep -qi adhoc; then
        unsigned=$((unsigned + 1))
        echo "no ad-hoc signature: $candidate" >&2
      fi
    fi
  done < <(find "$work/FlashForgeUI.app" -type f -print0)
  echo "$arch: $total Mach-O files, $unsigned without an ad-hoc signature"
  if [ "$unsigned" -ne 0 ] || [ "$total" -eq 0 ]; then
    exit 1
  fi

  if [ "$arch" = mac ]; then
    zipName="FlashForgeUI-$VERSION-mac.zip"
  else
    zipName="FlashForgeUI-$VERSION-arm64-mac.zip"
  fi
  (cd "$work" && zip -qry "../$zipName" FlashForgeUI.app)
done

node scripts/release/mac-finalize.cjs "$OUT" "$VERSION" "$CHANNEL" >/dev/null
rm -rf "$OUT/mac" "$OUT/mac-arm64"

echo "Release files in $OUT:"
ls -la "$OUT"
