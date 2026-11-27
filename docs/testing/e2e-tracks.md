# E2E: The Two Electron Tracks

One set of specs (`tests/e2e/electron/specs/*.spec.ts`), two tracks chosen by
`FFUI_E2E_TRACK` (`tests/e2e/electron/support/track.ts`): `emulator` (default) or
`hardware`. The runner scripts set it; never export it by hand.

Specs never fork on the track name — they parameterize over **target descriptors**
and branch on *capabilities*: `hasMaterialStation`, `supportsSftp` (real
EasySSH-provisioned printers only), `supportsManualConnect` (emulator multi-printer
instances get shifted ports `8999/8998`, `9099/9098`, … which the port-less manual
form cannot dial; it skips itself with an explanation). A track with nothing to run
reports a skip reason via `describeTrackSkipReason()` instead of silently passing.

## Emulator track

Seven models from
[flashforge-emulator-v2](https://gitlab.com/GhostTypes/flashforge-emulator-v2),
one instance per printer session (started once, shared by every step for that
model); check code `123`; `simulationMode: 'manual'` (nothing advances on its own):

| Label | Model | Serial | Ports | Material station |
| --- | --- | --- | --- | --- |
| Adventurer 5M Pro (emulated) | `adventurer-5m-pro` | `E2E-SN-5MPRO` | 8899 / 8898 | no |
| AD5X (emulated) | `adventurer-5x` | `E2E-SN-AD5X` | 8899 / 8898 | yes |
| Creator 5 (emulated) | `creator-5` | `E2E-SN-CREATOR5` | 8899 / 8898 | yes |
| Creator 5 Pro (emulated) | `creator-5-pro` | `E2E-SN-CREATOR5PRO` | 8899 / 8898 | yes |
| Adventurer 5M (emulated) | `adventurer-5m` | `E2E-SN-5M` | 8899 / 8898 | no |
| Adventurer 4 (emulated) | `adventurer-4` | `E2E-SN-AD4` | 8899 / 8898 | no |
| Adventurer 3 (emulated) | `adventurer-3` | `E2E-SN-AD3` | 8899 / 8898 | no |

`multi-printer.spec.ts` uses only the first four (`multiPrinter: true` in `track.ts`).

**Legacy targets (Adventurer 3 / 4)** have no HTTP API, and the app holds their TCP
channel, so their out-of-band client is `EmulatorStateClient`: it reads and sets the
emulator's state through its internal `/__state` and `/__scenario` routes (emulator
only). Their discovery reply has no serial number, so step 8 matches the discovery
row on the printer name, and the app matches the saved printer on IP or name.

Creator 5 instances are HTTP-only (no TCP server, even shifted ports — matching real
firmware behavior); needs emulator commit `6563d9f`+. Emulator root defaults to
`../flashforge-emulator-v2` (override `FF_EMULATOR_ROOT`; CI checks out to `emulator/`).
53 tests + 11 conditional skips, ~5 minutes, one worker, 15 app launches (two per printer
set plus the multi-printer launch).

**Process-group teardown — do not "simplify":** `emulator-harness.ts` spawns
`npm run headless:instance`, so the port binder is a **grandchild** (npm → tsx); npm
does not forward SIGTERM. The harness spawns `detached` on POSIX and kills the whole
group (`process.kill(-pid, …)`); Windows uses `taskkill /T` (no process groups).
Signalling only the child leaves 8899/8898 held and the next describe dies with
`EADDRINUSE` — invisible locally, exploded on first CI run.

## Hardware track

Same specs, real printers on the LAN.

- **Credentials resolve outside the working tree** (never committable):
  `$FFUI_E2E_HARDWARE_CONFIG` → `~/.flashforgeui-e2e/hardware-printers.json` → the
  developer's real profile (read-only). IPs are NEVER read from config — they
  resolve live by UDP discovery keyed on **serial** (the only stable identity;
  DHCP moves printers). Powered-off printers yield a discovery diagnostic, not a
  bare timeout.
- **Safety:** uploads run with Start Now unchecked; every upload is followed by
  `assertNotPrinting()` (reads `/detail` back; cancels + Clear Platform if a print
  somehow started). Fixtures removed after each upload step and again in `afterAll`.
- **Profile isolation:** fresh temp `userData` via `FFUI_USER_DATA_DIR`;
  `launchFFUI()` asserts the app honored it before any test runs. Do not relax that
  assertion.

## What the specs prove

### `printer-session.spec.ts` — one session per printer

For each target descriptor: one `test.describe.serial`, the printer created once
and the app launched once (seeded with that printer) in `beforeAll`, then these
steps in this order in that one window. Each step leaves the printer idle and the
window on the dashboard; a failed step skips the rest of that printer's steps.

1. **Saved-printer auto-connect** — tab carries the seeded name.
2. **Start Recent / Start Local gating** — pins the capability contract (Creator 5:
   both off; AD5X: Start Local off; others: both on). Paid for itself on first run
   — caught `buildFeatureSet()` discarding child declarations and `gcodeAvailable`
   dropped by the `backend-initialized` contextId guard.
3. **Raw G-code gating** (`@creator5`, skips on non-Creator 5) — Home Axes disabled
   with `Disabled: G-code unavailable`.
4. **LED on → off → on** — verified against `/detail`'s `lightStatus`, never the
   button's own styling.
5. **Upload without start** — verified **out of band** via `/gcodeList` (regression
   net for the alpha.10 `isAD5X is not defined` silent no-op — the failure was in
   the confirm handler, so render-only assertions would miss it).
6. **Material matching dialog rules** — every 3MF on material-station printers,
   single filament included; NEVER on 5M-series. The step closes the dialog and
   the uploader so the window is clean for the next step.
7. **SFTP round-trip** (only registered when `supportsSftp`, i.e. hardware): upload
   via GUI → see it in the SFTP file manager → delete → confirm gone from the
   printer itself.
8. **Disconnect + discovery connect** — closes the tab (the user's disconnect
   path, `MainWindow.disconnectAllPrinters()`), then scan → match by serial →
   connected, in the same window.
9. **Manual connect form** — regression net for alpha.9: named types skip the TCP
   probe, so the form must supply serial + check code without a second prompt.
   **This is the one extra launch per printer, with an empty profile.** After step
   1 the profile holds the printer's check code, and the app falls back to the
   saved code, so in the shared window "no second prompt" would pass even if the
   form's code were ignored. The app has no UI to forget a saved printer.

Fixtures are real slicer output. To run one printer's session:
`pnpm test:e2e:electron:emulator --grep "AD5X"`.

### Other specs

- `multi-printer.spec.ts` (its own single launch): two contexts, follows the real
  user flow (auto-connect choice dialog → "+" tab with its warning).
- `discord-hardware.spec.ts` (hardware only, outside `specs/` so the emulator
  runner skips it): real AD5X + webhook relay; needs `FFUI_E2E_AD5X_IP` +
  `FFUI_E2E_AD5X_CHECK_CODE`.
- Cross-cutting: every Electron test ends with `assertNoRendererErrors()` —
  fails on any `pageerror`/`console.error` from any window (Electron Autofill
  noise allowlisted). This turns "the UI looked fine" into an assertion.
