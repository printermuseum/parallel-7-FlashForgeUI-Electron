# Building and Releasing

This page tells you how to build the FlashForgeUI release files for Windows, Linux,
and macOS. One Linux or WSL machine builds the Linux and macOS files. Windows builds
the Windows files. The upload to GitLab is in
[../agent/release-state.md](../agent/release-state.md); this page stops at the files
in `dist/`.

The page is for two readers: coding agents that build releases for the maintainer, and
people who want to build the app themselves. The section
[For coding agents](#for-coding-agents) lists the problems that agents hit when they
drive WSL from Windows.

## What you build

| Platform | Files | Where to build | Command |
| --- | --- | --- | --- |
| Windows x64 | NSIS installer (`FlashForgeUI-Setup-<version>.exe`), portable `.exe` | Windows | `pnpm run build:win` |
| Linux | AppImage (x64), deb (amd64), rpm (x86_64 and aarch64) | Linux or WSL | `pnpm run build:linux` |
| macOS | `FlashForgeUI-<version>-mac.zip` (x64), `FlashForgeUI-<version>-arm64-mac.zip` | Linux or WSL | `pnpm run build:mac:linux` |
| macOS (native) | dmg and zip, x64 and arm64 | macOS | `pnpm run build:mac` |

Each build also writes the update-channel files that the app reads. The channel comes
from the version in `package.json`: `X.Y.Z-alpha.N` writes `alpha*.yml`, and `X.Y.Z`
writes `latest*.yml`.

Releases ship the macOS zips only, with no DMG. A DMG needs the macOS tool `hdiutil`,
and the in-app updater uses only the zip.

## Set up the build machine

You need Node.js 22 (Electron 39 bundles Node 22) and pnpm 10.23.0 (the
`packageManager` field in `package.json`). `corepack enable` gives you that exact pnpm
version.

### Windows

1. Install Node.js 22.
2. Run `corepack enable`.
3. Install Git.

### Linux or WSL

The tested machine is Windows 11 with WSL2 and Ubuntu 24.04. A native Ubuntu or
Debian machine works the same way.

1. In WSL only: set `networkingMode=mirrored` under `[wsl2]` in `%USERPROFILE%\.wslconfig`,
   and `systemd=true` under `[boot]` in `/etc/wsl.conf`. Then run `wsl --shutdown`.
   This is the tested setup.
2. Install the system packages:

   ```bash
   sudo apt update
   sudo apt install build-essential git rpm fakeroot zip unzip qemu-user-static binfmt-support
   ```

   `rpm` builds the rpm packages, and `fakeroot` builds the deb package.
3. Install [nvm](https://github.com/nvm-sh/nvm), then run `nvm install 22`.
4. Run `corepack enable`.
5. For the macOS build only: download the Linux x86_64 archive of `apple-codesign`
   0.29.0 from the
   [apple-platform-rs releases](https://github.com/indygreg/apple-platform-rs/releases).
6. Put its `rcodesign` file in `~/.local/bin`, and make sure that folder is on your
   `PATH`.

## Get the source

In WSL, clone into the Linux file system, for example `~/build/`. Do not build under
`/mnt/c`: it is slow, and it breaks file permissions and symlinks.

```bash
mkdir -p ~/build && cd ~/build
git clone https://gitlab.com/parallel-7/FlashForgeUI-Electron.git
cd FlashForgeUI-Electron
git checkout alpha
```

### The ff-api dependency

The app uses the published `@ghosttypes/ff-api` package (version `^3.0.0`) from public
npm. `pnpm install` downloads it. You don't need to build ff-api, and you don't need a
token or an `.npmrc`.

The package must contain `dist/esm/` and `palettes/`, because the WebUI page loads the
palette module from it.

**Optional: build against a local ff-api checkout.** Do this only when you change ff-api
and the app together. ff-api uses pnpm; `npm install` fails in it.

1. Clone and build ff-api in a sibling folder:

   ```bash
   cd ~/build
   git clone https://gitlab.com/GhostTypes/ff-5mp-api-ts.git
   cd ff-5mp-api-ts
   pnpm install --frozen-lockfile
   pnpm run build
   ```

2. Point the app at that folder. Use `link:` for a live link, or pack the library
   (`pnpm pack`) and install the package file:

   ```bash
   cd ~/build/FlashForgeUI-Electron
   pnpm add "@ghosttypes/ff-api@link:../ff-5mp-api-ts"
   # or: pnpm add "@ghosttypes/ff-api@file:../ff-5mp-api-ts/<file>.tgz"
   ```

A release must use a published ff-api version, never a `link:` or `file:`. Revert the
`package.json` and `pnpm-lock.yaml` changes before a release, and do not commit them.

## Build for Linux

```bash
pnpm install --frozen-lockfile
pnpm run build:linux
```

The build takes about 3 to 4 minutes. The files go to `dist/`.

`pnpm install` prints `Ignored build scripts: cpu-features, ssh2`. This is expected:
those are optional native add-ons, and `ssh2` uses its pure-JavaScript code. The
install step also downloads the go2rtc camera binaries.

## Build for macOS on Linux or WSL

Run this after `build:linux`. It uses the compiled app in `out/`, and builds it first
if `out/` is missing.

```bash
pnpm run build:mac:linux
```

The build takes about 1.5 minutes. The script
(`scripts/release/mac-from-linux.sh`) does these steps:

1. It makes the two app bundles with electron-builder.
2. It signs each bundle ad-hoc with `rcodesign`.
3. It checks that every Mach-O file (macOS program file) has an ad-hoc signature. Each
   architecture has 16.
4. It zips each bundle again and keeps the symlinks (14 per bundle).
5. It writes the `.blockmap` files and `<channel>-mac.yml` with
   `scripts/release/mac-finalize.cjs`.
6. It deletes the broken zips and `.yml` file that electron-builder wrote in `dist/`.

The release files go to `dist/mac-release/`. Each zip is about 126 MB (x64) or 134 MB
(arm64). If a zip is about 340 MB, it is an electron-builder zip with copied symlinks.
Do not ship it.

## Build for Windows

On Windows:

```powershell
pnpm install --frozen-lockfile
pnpm run build:win
```

The files go to `dist/`.

## Build on macOS

```bash
pnpm install --frozen-lockfile
pnpm run build:mac
```

This makes a dmg and a zip for x64 and arm64. electron-builder signs them ad-hoc
(`identity: '-'` in `electron-builder-config.cjs`). This path was not re-tested in the
1.0.7 cycle, because no Mac was available.

## Check the build

The packaged app must contain the palette module from ff-api. On Linux, check the
unpacked app:

```bash
ls dist/linux-unpacked/resources/webui/static/vendor/ff-api/palettes.js
grep 'palettes.js' dist/linux-unpacked/resources/webui/static/index.html
```

The import map in `index.html` must point to `./vendor/ff-api/palettes.js?v=<build stamp>`.

Before a release, also do a live test with real printers. See
[../agent/lessons.md](../agent/lessons.md).

## Publish

Upload order, the update feed, and the GitLab Release are in
[../agent/release-state.md](../agent/release-state.md). The branch and changelog steps
are in `CONTRIBUTING.md` → Releasing. Never put a token or password in a script that
you commit.

## For coding agents

These rules apply when you run the WSL build from a Windows session.

- **Run a script file, not an inline command.** `wsl.exe` mangles `$VAR` in an inline
  command: a variable that you set in the same command comes out empty. Write the steps
  to a `.sh` file, and run `wsl -d Ubuntu -- bash /mnt/c/<path>/script.sh`.
- **In Git Bash, stop path rewriting.** Set `MSYS_NO_PATHCONV=1`. If you do not, Git
  Bash changes `/mnt/c/...` to `C:/Program Files/Git/mnt/c/...`.
- **Load nvm and `~/.local/bin` yourself.** A non-interactive WSL shell loads neither.
  Start each script with:

  ```bash
  source ~/.nvm/nvm.sh
  export PATH="$HOME/.local/bin:$PATH"
  ```

  `bash -ic` also works, but prints harmless `cannot set terminal process group` lines.
- **Build local commits through a second remote.** If the commits are not pushed, add the
  Windows checkout as a remote of the WSL clone. Never push from the build clone.

  ```bash
  cd ~/build/FlashForgeUI-Electron
  git remote add local /mnt/c/<path>/FlashForgeUI-Electron
  git fetch local
  git checkout -B build-local local/alpha
  ```

- **Do not build ff-api for a normal build.** `pnpm install` gets the published package.
  Only if you test a local ff-api checkout, build `~/build/ff-5mp-api-ts` as in
  [The ff-api dependency](#the-ff-api-dependency), and fetch its local commits the
  same way.
- **If WSL hangs after Docker Desktop stops** (`HCS_E_CONNECTION_TIMEOUT`), run
  `wsl --shutdown` and try again.

Example script:

```bash
#!/usr/bin/env bash
set -euo pipefail
source ~/.nvm/nvm.sh
export PATH="$HOME/.local/bin:$PATH"

cd ~/build/FlashForgeUI-Electron
git fetch local && git checkout -B build-local local/alpha
pnpm install --frozen-lockfile
pnpm run build:linux
pnpm run build:mac:linux
```

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The rpm build fails | Install the `rpm` package |
| The deb build fails | Install `fakeroot` |
| `missing tool: rcodesign` | Put `rcodesign` in `~/.local/bin`, and add that folder to `PATH` |
| `pnpm` or `node` not found in a WSL script | Source `~/.nvm/nvm.sh` at the top of the script |
| `Cannot find module '@ghosttypes/ff-api'` | Run `pnpm install --frozen-lockfile`. If `package.json` has a `link:` to ff-api, build the sibling `ff-5mp-api-ts` clone |
| The build is very slow, or symlink errors | Move the clone out of `/mnt/c` into `~/build/` |
| A macOS zip is about 340 MB | It is the electron-builder zip. Use the files in `dist/mac-release/` |
