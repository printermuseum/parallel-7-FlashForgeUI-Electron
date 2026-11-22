/**
 * @fileoverview Headless smoke test of the main-process printer layer against flashforge-emulator-v2.
 *
 * It drives the same code the app uses, without Electron or a window:
 * ConnectionEstablishmentService (identify + ff-api `connectPrinter`), PrinterBackendAdapter
 * (feature set, commands, uploads) and snapshot-display (the polling shapes the renderer reads).
 * For every emulated printer it checks the connection, the status poll, the light, the job flow
 * (upload, start, pause, resume, cancel), the temperatures, and that the capabilities match the
 * model rules (filtration 5M Pro only, chamber Creator 5 Pro only, material station on the AD5X
 * and the Creator 5 series, no TCP channel on the Creator 5 series). It also checks that a
 * cancelled or timed-out connect closes its TCP connection.
 *
 * Start the emulator instances first (one per model, flashforge-emulator-v2
 * `pnpm run headless:supervisor -- --config <config.json>`), then run:
 *   pnpm exec tsx --tsconfig tsconfig.node.json scripts/emulator-backend-smoke.ts <config.json>
 * The config is the emulator supervisor config ({ instances: [{ instanceId, model, serial,
 * checkCode, httpPort, tcpPort }] }). Exit code 1 when any check fails.
 */

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { PrinterModelId } from '@ghosttypes/ff-api';
import type { DiscoveredPrinter } from '@shared/types/printer.js';
import { PrinterBackendAdapter } from '../src/main/managers/PrinterBackendAdapter.js';
import {
  ConnectionCancelledError,
  getConnectionEstablishmentService,
} from '../src/main/services/ConnectionEstablishmentService.js';
import { toPollingMaterialStation, toPollingPrinterStatus } from '../src/main/services/snapshot-display.js';

interface Instance {
  instanceId: string;
  model: string;
  serial: string;
  checkCode: string;
  httpPort: number;
  tcpPort: number;
}

/** Emulator model name -> ff-api model ID. */
const EMULATOR_MODEL: Record<string, PrinterModelId> = {
  'adventurer-5m': 'adventurer-5m',
  'adventurer-5m-pro': 'adventurer-5m-pro',
  'adventurer-5x': 'ad5x',
  'creator-5': 'creator-5',
  'creator-5-pro': 'creator-5-pro',
  'adventurer-3': 'adventurer-3',
  'adventurer-4': 'adventurer-4',
};

/** What the spec says each model can do. */
const EXPECTED: Record<
  string,
  { filtration: boolean; chamber: boolean; station: boolean; tcp: boolean; tools: number }
> = {
  'adventurer-5m': { filtration: false, chamber: false, station: false, tcp: true, tools: 1 },
  'adventurer-5m-pro': { filtration: true, chamber: false, station: false, tcp: true, tools: 1 },
  ad5x: { filtration: false, chamber: false, station: true, tcp: true, tools: 1 },
  'creator-5': { filtration: false, chamber: false, station: true, tcp: false, tools: 4 },
  'creator-5-pro': { filtration: false, chamber: true, station: true, tcp: false, tools: 4 },
  'adventurer-3': { filtration: false, chamber: false, station: false, tcp: true, tools: 1 },
  'adventurer-4': { filtration: false, chamber: false, station: false, tcp: true, tools: 1 },
};

let failures = 0;
const summary: string[] = [];
let current = { label: '', pass: 0, fail: 0 };

function check(label: string, ok: boolean, detail = ''): void {
  if (ok) current.pass++;
  else {
    current.fail++;
    failures++;
  }
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` - ${detail}` : ''}`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let value = await read();
  while (!done(value) && Date.now() < end) {
    await sleep(500);
    value = await read();
  }
  return value;
}

async function exercise(adapter: PrinterBackendAdapter, model: PrinterModelId, file: string): Promise<void> {
  const expected = EXPECTED[model];
  const caps = adapter.getFeatures().capabilities;

  // Capabilities match the model rules
  check('model', adapter.modelType === model, adapter.modelType);
  check('filtration capability', caps.filtration.available === expected.filtration);
  check('chamber capability', caps.chamber.available === expected.chamber);
  check('material station capability', caps.materialStation.available === expected.station);
  check('TCP command channel', caps.tcpCommandChannel === expected.tcp);
  check('tool count', caps.toolCount === expected.tools, String(caps.toolCount));
  check('light available', adapter.isFeatureAvailable('led-control'), caps.led.transport);
  check(
    'light transport',
    caps.led.transport === (caps.family === 'legacy' ? 'tcp' : 'http'),
    `${caps.family}/${caps.led.transport}`
  );
  check('gcode feature == TCP channel', adapter.isFeatureAvailable('gcode-commands') === expected.tcp);
  check('filtration feature gate', adapter.isFeatureAvailable('filtration') === expected.filtration);

  // Status poll (the polling shapes the renderer and the WebUI read)
  const snapshot = await adapter.getStatus();
  const status = toPollingPrinterStatus(snapshot);
  check('status poll', typeof status.state === 'string' && status.connectionStatus === 'connected', status.state);
  check(
    'per-tool temps only on multi-tool printers',
    expected.tools > 1 ? status.toolTemps?.length === expected.tools : status.toolTemps === undefined
  );
  check('chamber reading only with a chamber', (status.temperatures.chamber !== undefined) === expected.chamber);
  const station = toPollingMaterialStation(snapshot, model);
  check('material station in poll', (station !== null) === expected.station);
  if (station) {
    const ids = station.slots.map((s) => s.slotId);
    check(
      'slot IDs are native 1-based',
      ids.every((id) => id >= 1 && id <= 4),
      ids.join(',')
    );
    check('station carries the model for the palette', station.printerModelType === model);
  }

  // Job lists
  const recent = await adapter.getRecentJobs();
  check('recent jobs', recent.success, recent.error ?? `${recent.totalCount}`);
  const local = await adapter.getLocalJobs();
  check('local jobs', local.success, local.error ?? `${local.totalCount}`);

  // Job flow first: the emulator refuses a print while it heats after a temperature target.
  const modern = caps.family !== 'legacy';
  if (modern) {
    const cleared = await adapter.clearPlatform();
    check('clear platform', cleared.success, cleared.error);
  }
  const uploaded = await adapter.uploadFile(file, false, false);
  check('upload (no start)', uploaded.success, uploaded.error);
  const started = await adapter.startJob({
    operation: 'start',
    fileName: path.basename(file),
    leveling: false,
    startNow: true,
  });
  check('start stored job', started.success && started.started, started.error);
  const printing = await waitFor(
    () => adapter.getStatus(),
    (s) => s.job !== null && (s.state === 'Printing' || s.state === 'Paused')
  );
  check('job visible after start', printing.job !== null, `${printing.state} job=${printing.job?.fileName ?? 'none'}`);

  const paused = await adapter.pauseJob();
  check('pause', paused.success, paused.error);
  // The printer ignores a resume while it is still pausing, so wait for Paused.
  const afterPause = await waitFor(
    () => adapter.getStatus(),
    (s) => s.state === 'Paused'
  );
  check('state after pause', afterPause.state === 'Paused', afterPause.rawStatus);
  // Legacy M119 reports PAUSED also while pausing; give the pause time to finish.
  await sleep(1500);
  const resumed = await adapter.resumeJob();
  check('resume', resumed.success, resumed.error);
  const afterResume = await waitFor(
    () => adapter.getStatus(),
    (s) => s.state === 'Printing'
  );
  check('state after resume', afterResume.state === 'Printing', afterResume.rawStatus);
  const cancelled = await adapter.cancelJob();
  check('cancel', cancelled.success, cancelled.error);
  const afterCancel = await waitFor(
    () => adapter.getStatus(),
    (s) => !s.job?.isActive
  );
  check('job not active after cancel', !afterCancel.job?.isActive, afterCancel.rawStatus);
  if (modern) {
    const cleared = await adapter.clearPlatform();
    check('clear platform after cancel', cleared.success, cleared.error);
  }

  // Material-station upload with mappings (AD5X: on the upload; Creator 5: upload, then start)
  if (expected.station) {
    const mappings = [
      { toolId: 0, slotId: 1, materialName: 'PLA', toolMaterialColor: '#FFFFFF', slotMaterialColor: 'FFFFFF' },
    ];
    const withMappings = await adapter.uploadFile(file, true, false, mappings);
    check('station upload + start with mappings', withMappings.success && withMappings.started, withMappings.error);
    const mapped = await waitFor(
      () => adapter.getStatus(),
      (s) => s.job !== null
    );
    check('mapped job visible', mapped.job !== null, mapped.state);
    await adapter.cancelJob();
    await waitFor(
      () => adapter.getStatus(),
      (s) => !s.job?.isActive
    );
    await adapter.clearPlatform();
    const slot = await adapter.configureSlot(1, 'PLA', '#ff0000');
    check('configure slot 1', slot.success, slot.error);
  } else {
    const slot = await adapter.configureSlot(1, 'PLA', '#ff0000');
    check('configure slot refused without a station', !slot.success, slot.error);
  }

  // Light (from the model)
  const on = await adapter.setLedEnabled(true);
  check('light on', on.success, on.error);
  const off = await adapter.setLedEnabled(false);
  check('light off', off.success, off.error);

  // Homing needs the TCP command channel
  const homed = await adapter.homeAxes();
  check(expected.tcp ? 'home axes' : 'home axes refused (no TCP)', homed.success === expected.tcp, homed.error);

  // Filtration (5M Pro only)
  const filtration = await adapter.setFiltration('external');
  check(
    expected.filtration ? 'filtration external' : 'filtration refused',
    filtration.success === expected.filtration,
    filtration.error
  );
  if (expected.filtration) {
    const mode = await waitFor(
      () => adapter.getStatus(),
      (s) => s.filtration.mode === 'external',
      5000
    );
    check('filtration mode in status', mode.filtration.mode === 'external', mode.filtration.mode);
    await adapter.setFiltration('off');
  }

  // Temperatures last (the emulator then reports heating)
  check('bed temp set', (await adapter.setBedTemperature(50)).success);
  check('bed temp off', (await adapter.cancelBedTemperature()).success);
  check('extruder temp set', (await adapter.setExtruderTemperature(190)).success);
  check('extruder temp off', (await adapter.cancelExtruderTemperature()).success);
  const tool = await adapter.setToolTemperature(2, 200);
  check(expected.tools > 1 ? 'tool 2 temp set' : 'tool temp refused (one tool)', tool.success === expected.tools > 1);
  if (expected.tools > 1) check('tool 2 temp off', (await adapter.cancelToolTemperature(2)).success);
  const chamber = await adapter.setChamberTemperature(40);
  check(expected.chamber ? 'chamber temp set' : 'chamber refused', chamber.success === expected.chamber, chamber.error);
  if (expected.chamber) check('chamber temp off', (await adapter.cancelChamberTemperature()).success);
}

/** A TCP server that accepts the login and never answers, to hold a connect attempt open. */
async function silentServer(): Promise<{ port: number; closed: Promise<void>; close: () => void }> {
  let resolveClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const server = net.createServer((socket) => {
    socket.on('close', () => resolveClosed());
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  return { port, closed, close: () => server.close() };
}

/**
 * The connect abort checks fail with ff-api as of 2026-11-22: an abort during a TCP login
 * that gets no reply rejects only when the login gives up, and the TCP client opens the socket
 * again meanwhile (see docs/architecture/printer-backends.md). They pass once ff-api is fixed.
 */
async function abortChecks(): Promise<void> {
  console.log('\n== connect abort (known ff-api limit: see docs/architecture/printer-backends.md)');
  current = { label: 'connect abort', pass: 0, fail: 0 };
  const service = getConnectionEstablishmentService();

  const held = await silentServer();
  const printer: DiscoveredPrinter = {
    name: 'Silent',
    ipAddress: '127.0.0.1',
    serialNumber: '',
    commandPort: held.port,
  };
  const attempt = service.establishFinalConnection(printer, 'adventurer-4', { checkCode: '', forceLegacyMode: false });
  await sleep(500);
  check('one pending attempt', service.cancelPendingConnections() === 1);
  const error = await attempt.then(
    () => null,
    (e: unknown) => e
  );
  check('cancel rejects with ConnectionCancelledError', error instanceof ConnectionCancelledError, String(error));
  const released = await Promise.race([held.closed.then(() => true), sleep(3000).then(() => false)]);
  check('cancel closes the TCP connection', released);
  held.close();

  const slow = await silentServer();
  const started = Date.now();
  const timedOut = await service
    .establishFinalConnection({ ...printer, commandPort: slow.port }, 'adventurer-4', {
      checkCode: '',
      forceLegacyMode: false,
      timeoutMs: 1500,
    })
    .then(
      () => null,
      (e: unknown) => e as Error
    );
  check(
    'time limit rejects with a plain error',
    timedOut instanceof Error &&
      !(timedOut instanceof ConnectionCancelledError) &&
      /did not complete/.test(timedOut.message),
    timedOut?.message
  );
  check('time limit is honored', Date.now() - started < 5000, `${Date.now() - started} ms`);
  const slowReleased = await Promise.race([slow.closed.then(() => true), sleep(3000).then(() => false)]);
  check('time limit closes the TCP connection', slowReleased);
  slow.close();
  summary.push(`${current.label}: ${current.pass} passed, ${current.fail} failed`);
}

async function main(): Promise<void> {
  const configPath = process.argv[2];
  if (!configPath) throw new Error('usage: emulator-backend-smoke.ts <supervisor-config.json>');
  const { instances } = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { instances: Instance[] };
  const file = path.join(os.tmpdir(), 'ffui-backend-smoke.gcode');
  fs.writeFileSync(file, ';FLAVOR:Marlin\n;TIME:600\nG28\nG1 X10 Y10 F3000\nM104 S0\n');
  const service = getConnectionEstablishmentService();

  for (const inst of instances) {
    const model = EMULATOR_MODEL[inst.model];
    console.log(`\n== ${inst.instanceId} (${inst.model})`);
    current = { label: `${inst.instanceId} (${model})`, pass: 0, fail: 0 };
    const legacy = model === 'adventurer-3' || model === 'adventurer-4';
    const base: DiscoveredPrinter = {
      name: inst.instanceId,
      ipAddress: '127.0.0.1',
      serialNumber: legacy ? '' : inst.serial,
      eventPort: inst.httpPort,
      commandPort: inst.tcpPort,
    };

    // Connect paths: discovery (model known), manual form (model chosen), and an unknown model
    // that only a TCP printer can resolve (dual-API printers by M115, legacy printers by ff-api).
    const paths: Array<[string, DiscoveredPrinter]> = [
      ['discovered', { ...base, modelId: model }],
      ['manual form', legacy ? { ...base } : { ...base, modelId: model }],
    ];
    if (EXPECTED[model].tcp && !legacy) paths.push(['IP only (M115 probe)', { ...base, serialNumber: '' }]);

    for (const [label, printer] of paths) {
      try {
        const identity = await service.identifyPrinter(printer, 5000);
        check(`identify (${label})`, identity.success, identity.error ?? identity.modelId);
        const target: DiscoveredPrinter = {
          ...printer,
          serialNumber: printer.serialNumber || identity.serialNumber || '',
        };
        const api = await service.establishFinalConnection(target, identity.modelId, {
          checkCode: inst.checkCode,
          forceLegacyMode: false,
        });
        check(`connect (${label}) resolves ${model}`, api.model === model, api.model);
        const adapter = new PrinterBackendAdapter(api, {});
        try {
          await adapter.initialize();
          if (label === 'discovered') await exercise(adapter, model, file);
        } finally {
          await adapter.dispose();
        }
      } catch (e) {
        check(`connect (${label})`, false, `${(e as Error).name}: ${(e as Error).message}`);
      }
    }

    if (!legacy) {
      const wrong = await service
        .establishFinalConnection({ ...base, modelId: model }, model, { checkCode: 'WRONG', forceLegacyMode: false })
        .then(
          () => null,
          (e: unknown) => e as Error
        );
      check('wrong check code is rejected', wrong !== null && /check code/i.test(wrong.message), wrong?.message);
    }
    if (EXPECTED[model].tcp && !legacy) {
      // Force legacy mode: the app setting maps to the ff-api `forceLegacy` option.
      try {
        const api = await service.establishFinalConnection({ ...base, modelId: model }, model, {
          checkCode: inst.checkCode,
          forceLegacyMode: true,
        });
        check('force legacy gives the legacy family', api.family === 'legacy', `${api.family}/${api.model}`);
        await api.dispose();
      } catch (e) {
        check('force legacy', false, (e as Error).message);
      }
    }
    summary.push(`${current.label}: ${current.pass} passed, ${current.fail} failed`);
  }

  await abortChecks();

  console.log('\n== summary');
  for (const line of summary) console.log(`  ${line}`);
  console.log(`\n${failures === 0 ? 'ALL PASSED' : `${failures} FAILURE(S)`}`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
