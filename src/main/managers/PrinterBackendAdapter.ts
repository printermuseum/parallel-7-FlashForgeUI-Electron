/**
 * @fileoverview Thin app-side adapter around an ff-api printer backend.
 *
 * ff-api (`@ghosttypes/ff-api`) owns all printer behavior: one backend per printer family,
 * created by `connectPrinter()`. This adapter only adds what is app policy, not printer logic:
 * - The `PrinterFeatureSet` the IPC handlers, the renderer and the WebUI read: the ff-api
 *   `PrinterCapabilities` as they are, plus the camera URLs. The camera URLs combine what the
 *   printer reports, a fallback probe and the per-printer user settings (custom camera URL).
 *   User settings are app settings, never capabilities.
 * - The light follows `api.capabilities.led` only. ff-api drives it on every modern printer over
 *   HTTP (also a light the user fitted) and on legacy printers over TCP.
 * - `CommandResult` envelopes for the IPC handlers and routes, with ff-api `NotSupportedError` /
 *   `InvalidParameterError` turned into plain error messages.
 * - A filament-usage cache so a completed print keeps its last usage numbers.
 * - Material-mapping colors normalized to "#RRGGBB" before they go to the printer.
 *
 * Feature gating comes from `api.capabilities` (available / controllable / reason). The adapter
 * never inspects the model name to decide what the printer can do.
 *
 * Key exports:
 * - PrinterBackendAdapter: the per-context adapter (`api` is the ff-api backend)
 * - describeBackendError(): error to message, keeping the ff-api reason
 * - isClientSideBackendError(): true for NotSupported / InvalidParameter errors
 */

import {
  type FFGcodeFileEntry,
  type FiltrationMode,
  HttpPrinterBackend,
  InvalidParameterError,
  type MaterialMapping,
  NotSupportedError,
  type PrinterBackend,
  type PrinterModelId,
  type PrinterSnapshot,
  snapshotFromMachineInfo,
} from '@ghosttypes/ff-api';
import type {
  AD5XJobInfo,
  BackendCapabilities,
  BackendEvent,
  BackendEventType,
  BackendStatus,
  BasicJobInfo,
  CommandResult,
  FeatureStubInfo,
  GCodeCommandResult,
  JobListResult,
  JobOperationParams,
  JobStartResult,
  MaterialStationStatus,
  PrinterFeatureSet,
  PrinterFeatureType,
} from '@shared/types/printer-backend/index.js';
import { normalizeMaterialMappingColors } from '@shared/utils/materialColor.js';
import { normalizeCustomCameraSettings } from '@shared/utils/printerSettingsDefaults.js';
import { EventEmitter } from 'events';
import * as path from 'path';
import {
  canOverrideFeature,
  getFeatureOverrideSettingsKey,
  getFeatureStubMessage,
  getModelDisplayName,
} from '../utils/PrinterUtils.js';

/** Per-printer user settings that shape the feature set (app settings, not capabilities). */
export interface PerPrinterSettings {
  readonly customCameraEnabled?: boolean;
  readonly customCameraUrl?: string;
}

/** Retry interval for the fallback camera probe when the printer reports no stream URL. */
const FALLBACK_CAMERA_RETRY_MS = 60_000;

/** Every feature the app gates on. */
const ALL_FEATURES: readonly PrinterFeatureType[] = [
  'camera',
  'led-control',
  'filtration',
  'gcode-commands',
  'status-monitoring',
  'job-management',
  'material-station',
];

/** Turns any error into a message, keeping the ff-api reason for unsupported operations. */
export function describeBackendError(error: unknown): string {
  if (error instanceof NotSupportedError) return error.reason;
  if (error instanceof InvalidParameterError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

/** True when the error means "the request is not possible", not "the printer failed". */
export function isClientSideBackendError(error: unknown): boolean {
  return error instanceof NotSupportedError || error instanceof InvalidParameterError;
}

/** Normalized copy of the camera user settings. */
function normalizeSettings(settings: PerPrinterSettings): { customCameraEnabled: boolean; customCameraUrl: string } {
  const normalized = normalizeCustomCameraSettings({
    customCameraEnabled: settings.customCameraEnabled ?? false,
    customCameraUrl: settings.customCameraUrl ?? '',
  });
  return {
    customCameraEnabled: normalized.customCameraEnabled ?? false,
    customCameraUrl: normalized.customCameraUrl ?? '',
  };
}

/**
 * App adapter around one connected ff-api printer backend.
 */
export class PrinterBackendAdapter extends EventEmitter {
  private settings: { customCameraEnabled: boolean; customCameraUrl: string };
  private features: PrinterFeatureSet;
  private initialized = false;
  private oemCameraStreamUrl = '';
  private fallbackCameraStreamUrl = '';
  private lastFallbackProbeAt = 0;
  private fallbackProbe: Promise<void> | null = null;
  private disposed = false;
  private lastSnapshot: PrinterSnapshot | null = null;
  private lastStatusUpdate = new Date();
  private filamentUsageCache: { fileName: string; weight: number; length: number } | null = null;

  constructor(
    /** The ff-api backend. Use it for printer operations the adapter does not wrap. */
    public readonly api: PrinterBackend,
    settings: PerPrinterSettings = {}
  ) {
    super();
    this.settings = normalizeSettings(settings);
    this.features = this.buildFeatureSet();
  }

  /** The resolved ff-api model ID. */
  public get modelType(): PrinterModelId {
    return this.api.model;
  }

  /** Finishes setup: reads the first status so the camera URL and station data are known. */
  public async initialize(): Promise<void> {
    if (this.initialized) return;
    try {
      await this.getStatus();
    } catch (error) {
      console.warn(`[Backend] First status read failed: ${describeBackendError(error)}`);
    }
    this.initialized = true;
    this.emitEvent('initialized', { modelType: this.modelType, features: this.features });
  }

  /**
   * Applies changed per-printer settings (from the settings dialog). Returns the keys that
   * changed; emits `feature-updated` when any did.
   */
  public refreshPerPrinterSettings(settings: PerPrinterSettings): readonly string[] {
    const next = normalizeSettings(settings);
    const changedKeys: string[] = [];
    if (next.customCameraEnabled !== this.settings.customCameraEnabled) changedKeys.push('customCameraEnabled');
    if (next.customCameraUrl !== this.settings.customCameraUrl) changedKeys.push('customCameraUrl');
    if (changedKeys.length === 0) return changedKeys;
    this.settings = next;
    this.features = this.buildFeatureSet();
    this.emitEvent('feature-updated', { features: this.features, changedKeys });
    return changedKeys;
  }

  // ---- Status --------------------------------------------------------------------------

  /** Reads the printer and returns the ff-api status snapshot. */
  public async getStatus(): Promise<PrinterSnapshot> {
    let snapshot: PrinterSnapshot;
    if (this.api instanceof HttpPrinterBackend) {
      const info = await this.api.getMachineInfo();
      snapshot = snapshotFromMachineInfo(info, this.api.capabilities);
      this.updateCamera(info.CameraStreamUrl);
    } else {
      snapshot = await this.api.getStatus();
    }
    snapshot = this.applyFilamentUsageCache(snapshot);
    this.lastSnapshot = snapshot;
    this.lastStatusUpdate = new Date();
    return snapshot;
  }

  /** The last snapshot read, or null before the first read. */
  public getLastSnapshot(): PrinterSnapshot | null {
    return this.lastSnapshot;
  }

  /**
   * The firmware zeroes the usage estimate when a print completes. Keep the last values seen
   * while the same file was printing so the completion notice and Spoolman get real numbers.
   */
  private applyFilamentUsageCache(snapshot: PrinterSnapshot): PrinterSnapshot {
    const job = snapshot.job;
    if (!job) {
      if (snapshot.state === 'Ready') this.filamentUsageCache = null;
      return snapshot;
    }
    const { weightUsed, lengthUsed } = job.progress;
    if (job.isActive && (weightUsed > 0 || lengthUsed > 0)) {
      this.filamentUsageCache = { fileName: job.fileName, weight: weightUsed, length: lengthUsed };
      return snapshot;
    }
    if (snapshot.state === 'Completed' && this.filamentUsageCache?.fileName === job.fileName) {
      return {
        ...snapshot,
        job: {
          ...job,
          progress: {
            ...job.progress,
            weightUsed: this.filamentUsageCache.weight,
            lengthUsed: this.filamentUsageCache.length,
          },
        },
      };
    }
    return snapshot;
  }

  /** Material station view from the last snapshot (native 1-based slot IDs). */
  public getMaterialStationStatus(): MaterialStationStatus | null {
    if (!this.api.capabilities.materialStation.available) return null;
    const station = this.lastSnapshot?.materialStation;
    if (!station) {
      return {
        connected: false,
        slots: [],
        activeSlot: null,
        overallStatus: 'disconnected',
        errorMessage: 'Material station data not available yet',
        printerModelType: this.modelType,
      };
    }
    return {
      connected: station.connected,
      slots: station.slots.map((slot) => ({
        slotId: slot.slotId,
        materialType: slot.materialType,
        materialColor: slot.materialColor,
        isEmpty: slot.isEmpty,
      })),
      activeSlot: station.activeSlot,
      overallStatus: station.stateAction > 0 ? 'warming' : 'ready',
      errorMessage: null,
      printerModelType: this.modelType,
    };
  }

  // ---- Camera --------------------------------------------------------------------------

  /**
   * Applies the camera URL the printer reports. When it reports none, starts the fallback probe
   * in the background. The probe can take several seconds when nothing answers on the camera
   * port (each attempt waits for a time-out or a refused connection), so it must never hold up
   * a status read: the first read gates the backend registration, so a blocked read keeps the
   * printer "not connected" for the routes while its context is already listed.
   */
  private updateCamera(oemUrl: string): void {
    const next = (oemUrl || '').trim();
    if (next !== '') {
      this.setCameraUrls(next, '');
      this.lastFallbackProbeAt = 0;
      return;
    }
    if (this.oemCameraStreamUrl !== '') {
      // The printer stopped reporting its stream. Drop it now, do not wait for the probe.
      this.setCameraUrls('', this.fallbackCameraStreamUrl);
    }
    if (this.fallbackCameraStreamUrl !== '' || this.fallbackProbe) return;
    const now = Date.now();
    if (now - this.lastFallbackProbeAt < FALLBACK_CAMERA_RETRY_MS) return;
    this.lastFallbackProbeAt = now;
    this.fallbackProbe = this.probeFallbackCamera().finally(() => {
      this.fallbackProbe = null;
    });
  }

  private async probeFallbackCamera(): Promise<void> {
    let detected = '';
    try {
      detected = await this.api.detectCameraStream();
    } catch (error) {
      console.warn(`[Backend] Fallback camera probe failed: ${describeBackendError(error)}`);
      return;
    }
    // A stream URL the printer reported during the probe wins; a disposed adapter keeps quiet.
    if (this.disposed || this.oemCameraStreamUrl !== '') return;
    this.setCameraUrls('', detected);
  }

  /** Resolves when no fallback camera probe is running (for tests). */
  public async waitForCameraProbe(): Promise<void> {
    await this.fallbackProbe;
  }

  private setCameraUrls(oem: string, fallback: string): void {
    if (oem === this.oemCameraStreamUrl && fallback === this.fallbackCameraStreamUrl) return;
    const changed: string[] = [];
    if (oem !== this.oemCameraStreamUrl) changed.push('oemCameraStreamUrl');
    if (fallback !== this.fallbackCameraStreamUrl) changed.push('fallbackCameraStreamUrl');
    this.oemCameraStreamUrl = oem;
    this.fallbackCameraStreamUrl = fallback;
    this.features = this.buildFeatureSet();
    this.emitEvent('feature-updated', { features: this.features, changedKeys: changed });
  }

  // ---- Features ------------------------------------------------------------------------

  private buildFeatureSet(): PrinterFeatureSet {
    const customCameraEnabled = this.settings.customCameraEnabled;
    return {
      capabilities: this.api.capabilities,
      camera: {
        oemStreamUrl: this.oemCameraStreamUrl,
        fallbackStreamUrl: this.fallbackCameraStreamUrl,
        customUrl: customCameraEnabled ? this.settings.customCameraUrl : null,
        customEnabled: customCameraEnabled,
      },
    };
  }

  /** The current feature set (ff-api capabilities plus the camera URLs). */
  public getFeatures(): PrinterFeatureSet {
    return this.features;
  }

  public isFeatureAvailable(feature: string): boolean {
    const { capabilities: caps, camera } = this.features;
    switch (feature) {
      case 'camera':
        return (
          camera.oemStreamUrl.trim() !== '' ||
          camera.fallbackStreamUrl.trim() !== '' ||
          (camera.customEnabled && (camera.customUrl ?? '').trim() !== '')
        );
      case 'led-control':
        return caps.led.available && caps.led.controllable;
      case 'filtration':
        return caps.filtration.available && caps.filtration.controllable;
      case 'gcode-commands':
        return caps.gcode.available;
      case 'status-monitoring':
      case 'job-management':
        return true;
      case 'material-station':
        return caps.materialStation.available;
      default:
        return false;
    }
  }

  public getFeatureStubInfo(feature: string): FeatureStubInfo {
    const available = this.isFeatureAvailable(feature);
    const settingsKey = getFeatureOverrideSettingsKey(feature);
    return {
      feature,
      printerModel: getModelDisplayName(this.modelType),
      reason: available ? 'Available' : getFeatureStubMessage(feature, this.modelType),
      canBeEnabled: canOverrideFeature(feature),
      settingsPath: settingsKey || undefined,
    };
  }

  public getCapabilities(): BackendCapabilities {
    const caps = this.api.capabilities;
    const apiClients: ('new' | 'legacy')[] = [];
    if (caps.family !== 'legacy') apiClients.push('new');
    if (caps.tcpCommandChannel) apiClients.push('legacy');
    return {
      modelType: this.modelType,
      supportedFeatures: ALL_FEATURES.filter((name) => this.isFeatureAvailable(name)),
      apiClients,
      materialStationSupport: caps.materialStation.available,
      dualAPISupport: caps.family === 'dual-api',
    };
  }

  public getBackendStatus(): BackendStatus {
    return {
      initialized: this.initialized,
      connected: true,
      primaryClientConnected: true,
      secondaryClientConnected: this.api.capabilities.tcpCommandChannel,
      features: this.features,
      capabilities: this.getCapabilities(),
      materialStation: this.getMaterialStationStatus() ?? undefined,
      lastUpdate: this.lastStatusUpdate,
    };
  }

  // ---- Commands ------------------------------------------------------------------------

  /** Runs a boolean ff-api command and wraps it in a `CommandResult`. */
  public async run(op: () => Promise<boolean>, okMessage?: string, failMessage?: string): Promise<CommandResult> {
    try {
      const success = await op();
      return {
        success,
        data: success ? okMessage : undefined,
        error: success ? undefined : (failMessage ?? 'The printer rejected the command'),
        timestamp: new Date(),
      };
    } catch (error) {
      return { success: false, error: describeBackendError(error), timestamp: new Date() };
    }
  }

  public setBedTemperature(temperature: number): Promise<CommandResult> {
    return this.run(() => this.api.setBedTemp(temperature), 'Bed temperature set');
  }

  public cancelBedTemperature(): Promise<CommandResult> {
    return this.run(() => this.api.cancelBedTemp(), 'Bed heating turned off');
  }

  public setExtruderTemperature(temperature: number): Promise<CommandResult> {
    return this.run(() => this.api.setExtruderTemp(temperature), 'Extruder temperature set');
  }

  public cancelExtruderTemperature(): Promise<CommandResult> {
    return this.run(() => this.api.cancelExtruderTemp(), 'Extruder heating turned off');
  }

  /** Sets one tool heater (0-based). Creator 5 series only. */
  public setToolTemperature(toolIndex: number, temperature: number): Promise<CommandResult> {
    return this.run(() => this.api.setToolTemp(toolIndex, temperature), `Tool ${toolIndex} temperature set`);
  }

  /** Turns one tool heater off (0-based). Creator 5 series only. */
  public cancelToolTemperature(toolIndex: number): Promise<CommandResult> {
    return this.run(() => this.api.cancelToolTemp(toolIndex), `Tool ${toolIndex} heating turned off`);
  }

  /** Sets the chamber heater. Creator 5 Pro only (ff-api throws on other models). */
  public setChamberTemperature(temperature: number): Promise<CommandResult> {
    return this.run(() => this.api.setChamberTemp(temperature), 'Chamber temperature set');
  }

  public cancelChamberTemperature(): Promise<CommandResult> {
    return this.run(() => this.api.cancelChamberTemp(), 'Chamber heating turned off');
  }

  /** Homes all axes. Needs the TCP command channel (not on the Creator 5 series). */
  public homeAxes(): Promise<CommandResult> {
    return this.run(() => this.api.homeAxes(), 'Homing axes', 'Failed to home axes');
  }

  public pauseJob(): Promise<CommandResult> {
    return this.run(() => this.api.pauseJob(), 'Job paused', 'Failed to pause job');
  }

  public resumeJob(): Promise<CommandResult> {
    return this.run(() => this.api.resumeJob(), 'Job resumed', 'Failed to resume job');
  }

  public cancelJob(): Promise<CommandResult> {
    return this.run(() => this.api.cancelJob(), 'Job cancelled', 'Failed to cancel job');
  }

  /** Tells a modern printer that the build plate is clear after a print. */
  public clearPlatform(): Promise<CommandResult> {
    return this.run(() => this.api.clearPlatform(), 'Platform cleared', 'Failed to clear platform');
  }

  /** Turns the light on or off. ff-api picks the transport from the model (HTTP or TCP M146). */
  public setLedEnabled(enabled: boolean): Promise<CommandResult> {
    const label = enabled ? 'LED turned on' : 'LED turned off';
    return this.run(() => this.api.setLed(enabled), label, 'Failed to control LED');
  }

  /** Sets the air filtration mode. Adventurer 5M Pro only. */
  public setFiltration(mode: FiltrationMode): Promise<CommandResult> {
    return this.run(() => this.api.setFiltration(mode), `Filtration set to ${mode}`, 'Failed to set filtration');
  }

  /** Sets a slot's material and color (native 1-based slot ID). AD5X and Creator 5 series. */
  public configureSlot(slotId: number, materialName: string, hexColor: string): Promise<CommandResult> {
    return this.run(
      () => this.api.configureSlot(slotId, materialName, hexColor),
      'Slot configured',
      'Printer rejected the slot configuration'
    );
  }

  public async executeGCodeCommand(command: string): Promise<GCodeCommandResult> {
    const start = Date.now();
    try {
      const response = await this.api.sendGCode(command);
      return {
        success: true,
        command,
        response,
        executionTime: Date.now() - start,
        timestamp: new Date(),
      };
    } catch (error) {
      return {
        success: false,
        command,
        error: describeBackendError(error),
        executionTime: Date.now() - start,
        timestamp: new Date(),
      };
    }
  }

  // ---- Jobs ----------------------------------------------------------------------------

  public async getLocalJobs(): Promise<JobListResult> {
    try {
      const names = await this.api.getLocalFiles();
      const jobs: BasicJobInfo[] = names.map((fileName) => ({ fileName, printingTime: 0 }));
      return { success: true, jobs, totalCount: jobs.length, source: 'local', timestamp: new Date() };
    } catch (error) {
      return {
        success: false,
        error: describeBackendError(error),
        jobs: [],
        totalCount: 0,
        source: 'local',
        timestamp: new Date(),
      };
    }
  }

  public async getRecentJobs(): Promise<JobListResult> {
    try {
      // Legacy printers have no recent list; the first 10 stored files stand in for it.
      const entries: FFGcodeFileEntry[] =
        this.api.capabilities.family === 'legacy'
          ? (await this.api.getLocalFiles()).slice(0, 10).map((gcodeFileName) => ({ gcodeFileName, printingTime: 0 }))
          : await this.api.getRecentFiles();
      const jobs: (AD5XJobInfo | BasicJobInfo)[] = entries.map((entry) =>
        entry.gcodeToolDatas !== undefined
          ? {
              fileName: entry.gcodeFileName,
              printingTime: entry.printingTime,
              toolCount: entry.gcodeToolCnt,
              toolDatas: entry.gcodeToolDatas,
              totalFilamentWeight: entry.totalFilamentWeight,
              useMatlStation: entry.useMatlStation,
              _type: 'ad5x' as const,
            }
          : { fileName: entry.gcodeFileName, printingTime: entry.printingTime }
      );
      return { success: true, jobs, totalCount: jobs.length, source: 'recent', timestamp: new Date() };
    } catch (error) {
      return {
        success: false,
        error: describeBackendError(error),
        jobs: [],
        totalCount: 0,
        source: 'recent',
        timestamp: new Date(),
      };
    }
  }

  /**
   * Uploads a file and/or starts a print.
   * - `filePath` set: upload (see `uploadFile`).
   * - only `fileName`: start a stored file (`startNow` false means nothing to do).
   * Material mappings come in `additionalParams.materialMappings` (native 1-based slot IDs).
   */
  public async startJob(params: JobOperationParams): Promise<JobStartResult> {
    const mappings = (params.additionalParams?.materialMappings as MaterialMapping[] | undefined) ?? [];
    const fileName = params.fileName || (params.filePath ? path.basename(params.filePath) : '');
    try {
      if (params.filePath) {
        return await this.uploadFile(params.filePath, params.startNow, params.leveling, mappings, fileName);
      }
      if (!fileName) throw new Error('fileName or filePath is required');
      if (!params.startNow) {
        return { success: true, fileName, started: false, timestamp: new Date() };
      }
      const started = await this.api.startLocalJob({
        fileName,
        levelingBeforePrint: params.leveling,
        materialMappings: mappings.length > 0 ? normalizeMaterialMappingColors(mappings) : undefined,
      });
      if (!started) throw new Error('The printer did not start the job');
      return { success: true, fileName, started: true, timestamp: new Date() };
    } catch (error) {
      return { success: false, error: describeBackendError(error), fileName, started: false, timestamp: new Date() };
    }
  }

  /**
   * Uploads a file, with optional material mappings, and optionally starts it.
   *
   * The Creator 5 matches materials at print start: it never gets mappings on the upload. To
   * start, it uploads without starting and then starts the stored file with the mappings. The
   * AD5X takes the mappings on the upload.
   */
  public async uploadFile(
    filePath: string,
    startPrint: boolean,
    levelingBeforePrint: boolean,
    mappings: readonly MaterialMapping[] = [],
    fileNameOverride?: string
  ): Promise<JobStartResult> {
    const fileName = fileNameOverride || path.basename(filePath);
    // The printers report slot colors as raw strings, often without '#'. ff-api rejects those.
    const normalized = normalizeMaterialMappingColors(mappings);
    try {
      const httpOnly = this.api.capabilities.family === 'http-only';
      const startSeparately = httpOnly && startPrint;
      const uploaded = await this.api.uploadFile({
        filePath,
        startPrint: startSeparately ? false : startPrint,
        levelingBeforePrint,
        materialMappings: httpOnly || normalized.length === 0 ? undefined : normalized,
      });
      if (!uploaded) throw new Error('The printer rejected the upload');
      if (startSeparately) {
        const started = await this.api.startLocalJob({
          fileName,
          levelingBeforePrint,
          materialMappings: normalized.length > 0 ? normalized : undefined,
        });
        if (!started) throw new Error('The printer did not start the job after the upload');
      }
      return { success: true, fileName, started: startPrint, timestamp: new Date() };
    } catch (error) {
      return { success: false, error: describeBackendError(error), fileName, started: false, timestamp: new Date() };
    }
  }

  /** Thumbnail of the current job as a data URL, or null. */
  public async getModelPreview(): Promise<string | null> {
    const fileName = this.lastSnapshot?.job?.fileName ?? (await this.getStatus()).job?.fileName;
    return fileName ? this.getJobThumbnail(fileName) : null;
  }

  /** Thumbnail of a stored file as a data URL, or null. */
  public async getJobThumbnail(fileName: string): Promise<string | null> {
    if (!fileName) return null;
    try {
      const png = await this.api.getThumbnail(fileName);
      return png && png.length > 0 ? `data:image/png;base64,${png.toString('base64')}` : null;
    } catch (error) {
      console.warn(`[Backend] Thumbnail for ${fileName} failed: ${describeBackendError(error)}`);
      return null;
    }
  }

  // ---- Lifecycle -----------------------------------------------------------------------

  /** Closes every connection to the printer (the TCP channel sends logout). */
  public async dispose(): Promise<void> {
    this.disposed = true;
    this.filamentUsageCache = null;
    this.lastSnapshot = null;
    try {
      await this.api.dispose();
    } finally {
      this.emitEvent('disconnected');
      this.removeAllListeners();
    }
  }

  private emitEvent(type: BackendEventType, data?: unknown, error?: string): void {
    const event: BackendEvent = { type, timestamp: new Date(), data, error };
    this.emit(type, event);
    this.emit('backend-event', event);
  }
}
