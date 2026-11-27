<div align="center">

<img width="48" height="48" alt="icon" src="src/icons/icon.png" />

# FlashForgeUI

**A modern, open-source desktop and mobile interface for FlashForge 3D printers**

![Platforms](https://img.shields.io/badge/Platforms-Win%20%7C%20macOS%20%7C%20Linux-3178c6?style=flat)
![Downloads](https://img.shields.io/github/downloads/Parallel-7/FlashForgeUI-Electron/total?style=flat&color=brightgreen)
![Version](https://img.shields.io/gitlab/v/release/parallel-7%2FFlashForgeUI-Electron?include_prereleases&style=flat&color=orange&label=Version)
![License](https://img.shields.io/badge/License-MIT-blue?style=flat)

**Monitor and control your printer from your desktop or any device on your network &mdash; with more features than any official FlashForge software, completely free.**

## 📖 [User Guide & Wiki &rarr;](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/home)

Setup, printer pairing, camera configuration, and walkthroughs of every feature.

</div>

<div align="center">

| Get Started | |
| --- | --- |
| **[Download Stable](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/releases/permalink/latest)** | Recommended for most users |
| **[Download Latest Alpha](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/releases)** | Newest features, may be rough around the edges |
| **[User Guide & Wiki](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/home)** | Setup, pairing, and feature walkthroughs |

</div>

## Overview

FlashForgeUI connects directly to your FlashForge printer over your local network &mdash; no cloud account required. Watch live camera and temperature data, start and manage prints, control LEDs and filtration, and keep an eye on multiple printers at once. When you're away from your desk, the built-in WebUI gives you the same control from your phone or any browser, and headless mode lets you run it as a lightweight always-on server.

<div align="center">

## How It Compares

| Feature | FlashForgeUI | OrcaSlicer | Orca-FlashForge | FlashPrint |
| --- | --- | --- | --- | --- |
| **Open Source** | Yes | Yes | No | No |
| **Cross-Platform** | Yes | Yes | Yes | Yes |
| **Full Printer Control** | Yes | No | No | No |
| **Mobile / Remote Access** | Yes (WebUI) | No | No | No |
| **Multi-Printer Management** | Yes | No | No | No |
| **Camera Preview** | Yes | Yes | Yes | Yes |
| **Headless / Server Mode** | Yes | No | No | No |
| **Spoolman Integration** | Yes | No | No | No |
| **Discord Notifications** | Yes | No | No | No |
| **Preview File Metadata** | Full | Limited | Limited | No |

</div>

<div align="center">

## Features

| Capability | What You Get |
| --- | --- |
| **Live Monitoring** | Real-time status, temperatures, progress, layer count, and ETA &mdash; updated every few seconds |
| **Full Print Control** | Start, pause, resume, and cancel jobs • upload `.gcode` / `.gx` / `.3mf` files from the desktop or any browser • browse recent and local jobs with thumbnail previews |
| **Material Station** | 4-slot material station support for the AD5X and Creator 5 series • set slot material and color • tool-to-slot matching with color mismatch warnings when starting multi-material jobs |
| **[Camera Streaming](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/4.-Custom-Camera-Setup)** | Auto-detected OEM cameras plus custom RTSP/HTTP sources • watch from multiple devices at once |
| **[Multi-Printer Management](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/2.-Connecting-to-Multiple-Printers)** | Connect to several printers concurrently • tabbed desktop UI and dropdown WebUI selector • independent per-printer settings |
| **[Remote Access (WebUI)](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/3.-WebUI-Setup)** | Password-protected, mobile-friendly web interface with full feature parity to the desktop app |
| **[Headless Mode](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/Headless-Mode)** | Run as a server with no desktop UI &mdash; ideal for a Raspberry Pi or always-on machine |
| **[Spoolman Integration](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/5.-Spoolman-Integration)** | Track filament usage automatically • assign a spool per printer, or pick a spool per slot for each job on material-station printers |
| **[Notifications](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/Notifications)** | Desktop and Discord alerts for print completion, cooldown, and more |
| **Hardware Controls** | Temperature, LED, and filtration control • axis homing • clear platform • direct command terminal |
| **Printer File Manager** | Browse, rename, and delete files stored on the printer and on USB, with thumbnail previews &mdash; desktop and WebUI • 5M / 5M Pro / AD5X, requires SSH access via [FlashForge-EasySSH](https://gitlab.com/parallel-7/FlashForge-EasySSH) |
| **Calibration Assistant** | Read and analyze on-printer calibration data to help diagnose print quality &mdash; same models and SSH requirement as the file manager |
| **Remote Reboot** | Restart the printer from the app or a browser and reconnect automatically once it is back &mdash; same models and SSH requirement as the file manager |
| **Start with System** | Optionally launch at login on Windows, macOS, and Linux &mdash; start minimized, minimize to the tray, and let prints run unattended |
| **[Customizable UI](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/Customizing-the-Desktop-UI)** | Drag-and-drop layouts, light/dark themes, and custom color palettes on both desktop and WebUI |

</div>

<div align="center">

## Supported Printers

| Printer | Support | Material Station | Notes |
| --- | --- | --- | --- |
| **Creator 5 Pro** | Full | Yes (4 slots) | Includes filtration control • start jobs by uploading a `.3mf` (stored files can't be started) |
| **Creator 5** | Full | Yes (4 slots) | Start jobs by uploading a `.3mf` (stored files can't be started) |
| **AD5X** | Full | Yes (4 slots) | Multi-material 3MF printing |
| **Adventurer 5M Pro** | Full | No | Includes filtration control |
| **Adventurer 5M** | Full | No | |
| **Adventurer 3 / 4** | Full | No | Legacy API |
| **Older Models** | Legacy Mode | No | Untested, basic control |

**Newer printers (5M series and up) require LAN-only mode and a one-time pairing code &mdash; see [Pairing Your Printer](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/1.-Pairing-your-printer).**

The SSH-based tools (file manager, calibration assistant, remote reboot) currently support the Adventurer 5M / 5M Pro / AD5X only. The Creator 5 series does not accept raw G-code commands such as axis homing.

</div>

<div align="center">

## Quick Start

| Step | Instructions |
| --- | --- |
| **1. Download** | Grab the [latest release](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/releases/permalink/latest) for your platform |
| **2. Install** | **Windows:** run the `.exe` installer<br>**macOS:** unzip the `-mac.zip` (`-arm64-mac.zip` for Apple Silicon) and drag `FlashForgeUI.app` to Applications<br>**Linux:** install the `.deb` or `.rpm`, or run the `.AppImage` directly &mdash; on Ubuntu 24.04+ prefer the `.deb`, see [Linux Notes](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/Auto-Start#sandbox--apparmor-on-ubuntu-2404) |
| **3. Connect** | Launch the app, use auto-discovery or enter your printer's IP, and add the [pairing code](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/1.-Pairing-your-printer) if prompted |
| **4. Configure** | Optional: set up [remote access](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/3.-WebUI-Setup), [Discord alerts](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/Notifications), [Spoolman](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/5.-Spoolman-Integration), and [custom cameras](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/4.-Custom-Camera-Setup) |

Full setup walkthroughs and troubleshooting live in the **[Wiki](https://gitlab.com/parallel-7/FlashForgeUI-Electron/-/wikis/home)**.

</div>

<div align="center">

## Building from Source

</div>

You need [Node.js](https://nodejs.org/) 22 and [pnpm](https://pnpm.io/) 10 (`corepack enable` picks up the pinned version). All dependencies, including the `@ghosttypes` and `@parallel-7` scoped packages, are public on npm. You do not need an `.npmrc`, a token, or GitHub Packages access to build from source. `pnpm install` also downloads the bundled [go2rtc](https://github.com/AlexxIT/go2rtc) camera binary.

```bash
pnpm install      # install dependencies
pnpm dev          # start with hot reload
pnpm build        # build main, renderer, and WebUI
pnpm build:win    # package a Windows installer
pnpm build:mac    # package a macOS build (on a Mac)
pnpm build:linux  # package Linux artifacts
pnpm build:mac:linux  # package the macOS zips on Linux or WSL (after build:linux)
```

The full guide, with the machine setup for Windows, Linux, WSL, and macOS, is in [docs/tooling/building.md](docs/tooling/building.md).

<div align="center">

## Contributing

</div>

Contributions are welcome. Development happens on the **`alpha`** branch, and `main` only receives stable releases. Branch from `alpha` and open your pull request against `alpha`. **[CONTRIBUTING.md](CONTRIBUTING.md)** covers setup, code standards, testing, and the release workflow.

<div align="center">

![Electron](https://img.shields.io/badge/Electron-39.8.10-47848f?style=flat&logo=electron)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9.3-3178c6?style=flat&logo=typescript)
![Vite](https://img.shields.io/badge/Vite-7.3.6-646cff?style=flat&logo=vite)
![Express](https://img.shields.io/badge/Express-5.3.0-000000?style=flat&logo=express)

## License

MIT License &mdash; Copyright (c) 2025 GhostTypes

</div>
