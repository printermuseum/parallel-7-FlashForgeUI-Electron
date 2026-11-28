# Release State

Volatile snapshot — update at every release or branch milestone. Last updated:
2026-11-27.

## Current

- **Stable: 1.0.6** (2026-11-21, tag `v1.0.6` @ `b0a8363`) — the **GitLab bridge release**. Its only user-facing changes are
  the Creator 5 chamber/filtration fixes and the move to GitLab: the app now updates
  from the GitLab update feed (below) instead of GitHub Releases. 1.0.6 was also
  published once on GitHub, so existing ≤1.0.5 installs (stable and alpha channel)
  update to it and then switch to GitLab. **Never delete that GitHub release or the
  GitHub repo** — installs that skip 1.0.6 still check it. Archiving is fine.
- **Previous stable: 1.0.5** (2026-10-17; re-released 2026-10-21 with ad-hoc-signed
  macOS builds).
- **Latest alpha: 1.0.7-alpha.1** (2026-11-27, tag `v1.0.7-alpha.1`), the first alpha on GitLab:
  ff-api 3.0.0 backends, slicer-meta 1.6.0. The update feed's `alpha*.yml` point to it;
  `latest*.yml` stay on 1.0.6.
- **README stable links are pinned** to `/-/releases/v<stable>` (now `v1.0.6`) on `main`
  and `alpha`. GitLab has no pre-release flag, so `/-/releases/permalink/latest` would
  point to the newest alpha. Update the pin at every stable release.
- **Dependencies on `alpha`:** `@ghosttypes/ff-api` `^3.0.0` (the per-family backend
  rewrite, published on public npm 2026-11-27) and `@parallel-7/slicer-meta` `1.6.0`
  (1.6.0 fixes slicer detection for OrcaSlicer 2.5 files). Both install from the registry.
  Live-tested with real printers for 1.0.7-alpha.1.
- **GitLab MR !1** (camera fullscreen toggle, by llevity) is cherry-picked onto local `alpha` (author kept). The hashes differ from the MR, so close the MR by hand after the push, with a thank-you.
- **Fixed for 1.0.7:** the About dialog docs button now opens the wiki (`ABOUT_DIALOG_LINKS` in `src/main/ipc/handlers/dialog-handlers.ts`).

## Planned for the 1.0.7 cycle

**Electron 39 → 44.** Electron 39 is EOL with 4 open advisories (fixed ≥41.10.6).
Known migration work:

- macOS notifications need a code-signed app from 42 (builds carry only ad-hoc
  signatures — verify sufficiency before upgrading).
- Electron stops downloading its binary in `postinstall` from 42 (check e2e).
- Dialogs stop remembering the last folder from 43 (add `defaultPath` tracking in
  `job-handlers.ts`).
- `openAsHidden` removed in 44 (`AutoLaunchService.ts`); macOS 13+ required in 44;
  bundled Node → 24 (bump the build machines from Node 22).
- Sync `safeStorage` APIs used by `SecureStorage.ts` go away in 46.

## Release flow (GitLab, built by hand)

Overview and branch steps: `CONTRIBUTING.md` → Releasing. Channel derivation and
changelog mechanics: [lessons.md](lessons.md) §22–24. GitHub Actions can no longer
run (the GitHub account is restricted), and GitLab's free tier has no macOS runners,
so builds are local. Machine setup, the optional local ff-api build, and the WSL rules for
agents are in [../tooling/building.md](../tooling/building.md).

| Platform | Where | Command |
|---|---|---|
| Windows (nsis + portable) | Windows | `pnpm run build:win` |
| Linux (AppImage, deb, rpm) | WSL Ubuntu, repo clone in `~/build/` (not `/mnt/c`) | `pnpm run build:linux` |
| macOS (zip, x64 + arm64) | WSL Ubuntu, after `build:linux` | `pnpm run build:mac:linux` |

**macOS from Linux.** electron-builder skips code signing on Linux, and its Linux-built
mac zip replaces the app's symlinks with copies (≈340 MB, broken bundle). Do not ship
it. `pnpm run build:mac:linux` (`scripts/release/mac-from-linux.sh`) makes the release
files instead:

1. electron-builder produces `dist/mac/` and `dist/mac-arm64/`.
2. Each `FlashForgeUI.app` is copied with `cp -a` and signed ad-hoc with
   `rcodesign sign`. The script checks every Mach-O file with
   `rcodesign print-signature-info` (ADHOC flag; 16 files per arch). `rcodesign verify`
   is buggy for ad-hoc signatures — do not rely on it.
3. Each bundle is zipped with symlinks kept (`zip -qry`; 14 symlinks). The zips are
   ≈126 MB (x64) and ≈134 MB (arm64).
4. `scripts/release/mac-finalize.cjs` writes the blockmaps and `<channel>-mac.yml` from
   the re-zipped files with electron-builder's own `buildBlockMap`.
5. The broken Linux-built zips and mac yml in `dist/` are deleted.

Upload the files in `dist/mac-release/`. The run takes about 1.5 minutes.

No DMG: it needs macOS `hdiutil`. electron-updater only uses the zip on macOS
(`MacUpdater` requires it), so a DMG only matters for first-time downloads.

**Update feed.** The app reads the generic package
`https://gitlab.com/api/v4/projects/89192765/packages/generic/flashforgeui/updates/`
(`publish` in `electron-builder-config.cjs`). It holds all `latest*.yml` and
`alpha*.yml` files, plus only the files that the updater downloads: the Windows
installer and the two mac zips, each with its `.blockmap`. Linux does not download
updates (it only shows a notice), so the Linux packages go only to the release
package. Downloads are anonymous, and Range requests work, so Windows differential
updates work.

- Upload the binaries first and the `.yml` files last, so the feed never names a
  missing file.
- Before you upload a channel file, delete the old file with the same name. GitLab
  keeps duplicate file names in one package version
  (`DELETE /projects/89192765/packages/<package_id>/package_files/<file_id>`).
- Keep the previous version's `.blockmap` files in the feed. Differential download
  finds the old blockmap by replacing the version in the file name. You can delete
  older installers.

**Stable releases and the alpha channel.** For a stable release, also upload copies of
the `latest*.yml` files as `alpha*.yml`, so alpha-channel installs move to the stable
build.

**Release package and GitLab Release.** Upload every artifact plus `SHA256SUMS.txt` to
the generic package `releases`, version `v<version>`. Then create the GitLab Release
for tag `v<version>` with the notes from the CHANGELOG section and a link to each
file (`link_type: package`, `direct_asset_path: /<file>`). Uploads use
`glab api -X PUT projects/89192765/packages/generic/<name>/<version>/<file> --input <file>`.
Check each upload against the `file_sha256` value from the package_files API.
