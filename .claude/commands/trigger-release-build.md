# Release Build Command

You are helping the user build and publish a FlashForgeUI-Electron release.

Releases are built by hand and published on GitLab. The GitHub Actions workflow
(`.github/workflows/release.yml`) is frozen and no longer runs. Do not run
`gh workflow run`.

## Read first

- `docs/tooling/building.md` — build machine setup and the build commands for each
  platform, plus the WSL rules for agents.
- `docs/agent/release-state.md` — current versions, the update feed, the upload order,
  and the GitLab Release steps.
- `CONTRIBUTING.md` → Releasing — the branch, version, and changelog steps.

## Steps

1. Read `version` in `package.json`. `X.Y.Z-alpha.N` publishes to the `alpha` channel,
   and `X.Y.Z` publishes to `latest`.
2. Check that `CHANGELOG.md` has a complete `## [<version>] - <date>` section.
3. Check that `@ghosttypes/ff-api` is a published version, not `link:`.
4. Build Windows on Windows: `pnpm run build:win`.
5. Build Linux in WSL: `pnpm run build:linux`.
6. Build macOS in WSL: `pnpm run build:mac:linux`. Ship the zips in
   `dist/mac-release/`. There is no DMG.
7. For a stable release, make sure the live test on real printers is done.
8. Ask the user to confirm before any upload, tag, or push.
9. Upload and create the GitLab Release as in `docs/agent/release-state.md`.
