# Printer Backends

The printer backends live in `@ghosttypes/ff-api`, not in this app. ff-api has one
backend per printer family and a connect factory that picks the family. The app wraps
each connected backend in a thin adapter that holds app policy only. Nothing in the
app talks printer protocols, keeps a PID table, or switches on the model name to
decide what a printer can do.

## ff-api families

```
PrinterBackend (abstract; unsupported operations throw NotSupportedError)
├── HttpPrinterBackend (modern HTTP API)
│   ├── DualApiBackend (HTTP + TCP)
│   │   ├── Adventurer5MBackend
│   │   ├── Adventurer5MProBackend
│   │   └── AD5XBackend           # material station (ms_cmd, msConfig_cmd)
│   └── Creator5Backend           # Creator 5 and Creator 5 Pro, HTTP only, no TCP code
└── LegacyBackend                 # Adventurer 3, Adventurer 4, other TCP printers
```

`connectPrinter(target, options)` verifies the serial number and check code, resolves
the model and returns the ready backend. Options: `checkCode`, `forceLegacy` (the
per-printer "Force Legacy API" setting), `httpPort` / `tcpPort`, `timeoutMs`, and
`signal` (an `AbortSignal`; an abort closes every connection the attempt opened and
rejects with `ConnectAbortedError`).

## App layer

- **`ConnectionEstablishmentService`** (`src/main/services/`) — `identifyPrinter()`
  takes the model from the discovery product ID (or the `modelId` that ff-api discovery
  resolved, or the model chosen in the manual connect form). Only a printer without a
  model gets one unauthenticated TCP `M115` probe, which also reports the serial number.
  `establishFinalConnection()` calls `connectPrinter()` with a time limit
  (`FINAL_CONNECTION_TIMEOUT_MS`, 45 s) and an `AbortController`.
  `cancelPendingConnections()` aborts the attempts in progress (app quit, headless
  shutdown). A cancel rejects with `ConnectionCancelledError`; callers return
  `{ cancelled: true }` and show no error. Never race `connectPrinter` against a timer.
  The force-legacy setting is ignored for HTTP-only printers (they have no TCP server).
  Known ff-api limit (2026-11-22): on a TCP login that gets no reply (legacy printers,
  force-legacy, the `M115` probe), an abort rejects only when the login gives up (about
  10 s for the A3/A4 clients, about 50 s for the generic client), and the TCP client opens
  the socket again during that time. Fix belongs in ff-api (`FlashForgeTcpClient` has no
  disposed state; `guardedInit` waits for the login).
- **`PrinterBackendAdapter`** (`src/main/managers/`) — one per context; `adapter.api`
  is the ff-api backend. It holds app policy only:
  - The `PrinterFeatureSet`: the ff-api `PrinterCapabilities` as they are
    (`features.capabilities`) plus the camera URLs (`features.camera`: printer-reported
    URL, fallback probe, user custom URL). Per-printer user settings (custom camera,
    force legacy) are app settings, never capabilities.
  - `CommandResult` envelopes; ff-api `NotSupportedError` / `InvalidParameterError`
    become plain error messages (`describeBackendError`). WebUI routes answer 400 for
    them (`sendBackendError` in `route-helpers.ts`).
  - A filament-usage cache so a completed print keeps its last usage numbers.
  - Material-mapping colors normalized to `#RRGGBB`. The Creator 5 uploads, then starts
    with the mappings; the AD5X takes the mappings on the upload.
- **`PrinterBackendManager`** — the context-to-adapter map and per-context forwarding.
- **`snapshot-display.ts`** (`src/main/services/`) — maps the ff-api `PrinterSnapshot`
  status model to the polling shapes the renderer and the WebUI read. Display mapping
  only; there is no status transformer in the app.

## Rules

- **Capabilities come from ff-api.** Filtration is Adventurer 5M Pro only, chamber
  control is Creator 5 Pro only, the material station is on the AD5X and the Creator 5
  series, the Creator 5 series has no TCP command channel (no G-code, no homing). Do not
  re-derive any of these from `/product` or from the printer name.
- **The light comes from the model.** Every modern printer drives its light with HTTP
  `lightControl_cmd`, also a light the user fitted (`/product` `lightCtrlState` is a fixed
  0 on the base 5M and the AD5X; never read it). Legacy printers use TCP. There is no
  custom LED setting; an old `customLedsEnabled` key in `printer_details.json` is dropped
  on load.
- **Slot IDs are the printer's native 1-based IDs** end to end.
- **Saved printers store `modelType`** (an ff-api `PrinterModelId`). An old save with only
  `printerModel` is migrated once with `detectPrinterModelType()` (the ff-api name
  resolver) and saved again with the model the backend reports. The connected backend is
  the authority on the model (ff-api re-reads the PID on `/detail`).
- **Legacy mode is per-printer:** the saved `forceLegacyMode` becomes the ff-api
  `forceLegacy` option, never a global override.

## Gating contracts pinned by tests

- Creator 5 series: no resident-file material mappings → Start Recent AND Start Local
  disabled; `#btn-home-axes` disabled (no G-code passthrough).
- AD5X: no local file list → Start Local disabled only.
- Pinned in `tests/e2e/electron/specs/creator5-gating.spec.ts` (renderer
  `controls-grid.ts` + WebUI `panels.ts`/`dialogs.ts`); change them together.

## Verification

`scripts/emulator-backend-smoke.ts` drives this layer (identify, connect, adapter,
snapshot display) headless against flashforge-emulator-v2 instances, one per model.
See the file header for the command.
