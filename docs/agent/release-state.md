# Release State

Volatile snapshot — update at every release or branch milestone. Last updated:
2026-11-21.

## Current

- **Stable: 1.0.6** — the **GitLab bridge release**. Its only user-facing changes are
  the Creator 5 chamber/filtration fixes and the move to GitLab: the app now updates
  from the GitLab update feed (below) instead of GitHub Releases. 1.0.6 was also
  published once on GitHub, so existing ≤1.0.5 installs (stable and alpha channel)
  update to it and then switch to GitLab. **Never delete that GitHub release or the
  GitHub repo** — installs that skip 1.0.6 still check it. Archiving is fine.
- **Previous stable: 1.0.5** (2026-10-17; re-released 2026-10-21 with ad-hoc-signed
  macOS builds).
- **`alpha`:** bump to `1.0.7-alpha.1` after 1.0.6 (lessons §22).
- **Pending dependency bumps:** `@ghosttypes/ff-api` 2.1.0 and
  `@parallel-7/slicer-meta` 1.5.3 (releases ship 2.0.3 / 1.5.0).
- **Held for 1.0.7-alpha:** GitLab MR !1 (camera fullscreen toggle, by llevity).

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
so builds are local:

| Platform | Where | Command |
|---|---|---|
| Windows (nsis + portable) | Windows | `pnpm run build:win` |
| Linux (AppImage, deb, rpm) | WSL Ubuntu, repo clone in `~/build/` (not `/mnt/c`) | `pnpm run build:linux` |
| macOS (zip, x64 + arm64) | WSL Ubuntu | see below |

**macOS from Linux.** electron-builder skips code signing on Linux, and its Linux-built
mac zip replaces the app's symlinks with copies (≈340 MB, broken bundle). Do not ship
it. Instead:

1. `pnpm exec electron-builder --mac zip --x64 --arm64 --publish never --config electron-builder-config.cjs`
   (only to produce `dist/mac/` and `dist/mac-arm64/`).
2. Copy each `FlashForgeUI.app` out with `cp -a`, then sign it ad-hoc:
   `rcodesign sign FlashForgeUI.app`. Confirm every Mach-O file has a signature with
   `rcodesign print-signature-info` (ADHOC flag). `rcodesign verify` is buggy for ad-hoc
   signatures — do not rely on it.
3. Zip with symlinks kept: `zip -qry FlashForgeUI-<v>-mac.zip FlashForgeUI.app`
   (and `-arm64-mac.zip`). The two zips are ≈130 MB each.
4. Generate the blockmaps and `<channel>-mac.yml` from the re-zipped files. The helper
   `~/build/tools/mac-finalize.cjs <dir> <version> <latest|alpha>` uses
   electron-builder's own `buildBlockMap`.

No DMG: it needs macOS `hdiutil`. electron-updater only uses the zip on macOS
(`MacUpdater` requires it), so a DMG only matters for first-time downloads.

**Update feed.** The app reads the generic package
`https://gitlab.com/api/v4/projects/89192765/packages/generic/flashforgeui/updates/`
(`publish` in `electron-builder-config.cjs`). It holds `latest*.yml`, `alpha*.yml`, and
the installers and blockmaps that they name. Downloads are anonymous, and Range
requests work, so Windows differential updates work. When you upload a new channel
file, first delete the old file with the same name. GitLab keeps duplicate file names
in one package version.

**Stable releases and the alpha channel.** For a stable release, also upload copies of
the `latest*.yml` files as `alpha*.yml`, so alpha-channel installs move to the stable
build.

**GitLab Release.** Create the release for tag `v<version>` with the notes from the
CHANGELOG section, and link the installers in the package registry.
