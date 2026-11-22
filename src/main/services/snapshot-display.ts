/**
 * @fileoverview Display mapping from the ff-api status model to the WebUI polling shapes.
 *
 * ff-api (`backend.getStatus()`) returns one normalized `PrinterSnapshot` for every printer
 * family. This file only renames fields into the `PrinterStatus` / `MaterialStationStatus`
 * shapes that the WebSocket clients already read, and fills display defaults. It holds no
 * printer logic.
 *
 * Key exports:
 * - toPollingPrinterStatus(): snapshot -> polling `PrinterStatus`
 * - toPollingMaterialStation(): snapshot -> polling `MaterialStationStatus` (native slot IDs)
 * - createDefaultPrinterStatus() / createDefaultMaterialStation(): empty display shapes
 */

import type { PrinterModelId, PrinterSnapshot, TemperatureReading } from '@ghosttypes/ff-api';
import type { CurrentJobInfo, MaterialStationStatus, PrinterStatus, TemperatureData } from '@shared/types/polling.js';

const JOB_DISPLAY_STATES: ReadonlySet<PrinterStatus['state']> = new Set(['Printing', 'Paused', 'Pausing', 'Completed']);

function toTemperature(reading: TemperatureReading): TemperatureData {
  return { current: reading.current, target: reading.target, isHeating: reading.isHeating };
}

function toCurrentJob(snapshot: PrinterSnapshot): CurrentJobInfo | null {
  const job = snapshot.job;
  // A finished job stays visible through Completed so the notification can read it.
  if (!job || !JOB_DISPLAY_STATES.has(snapshot.state)) return null;
  const p = job.progress;
  return {
    fileName: job.fileName,
    displayName: job.fileName,
    startTime: new Date(Date.now() - p.elapsedSeconds * 1000),
    progress: {
      percentage: p.percentage,
      currentLayer: p.currentLayer,
      totalLayers: p.totalLayers,
      timeRemaining: p.timeRemainingMinutes,
      elapsedTime: Math.floor(p.elapsedSeconds / 60),
      elapsedTimeSeconds: p.elapsedSeconds,
      weightUsed: p.weightUsed,
      lengthUsed: p.lengthUsed,
      formattedEta: p.formattedEta || undefined,
      completionTime: p.completionTime,
    },
    isActive: job.isActive,
  };
}

/** Maps the ff-api snapshot to the polling `PrinterStatus`. */
export function toPollingPrinterStatus(snapshot: PrinterSnapshot): PrinterStatus {
  return {
    state: snapshot.state,
    temperatures: {
      bed: toTemperature(snapshot.temperatures.bed),
      extruder: toTemperature(snapshot.temperatures.extruder),
      ...(snapshot.temperatures.chamber ? { chamber: toTemperature(snapshot.temperatures.chamber) } : {}),
    },
    // Per-tool readings only on multi-tool printers; single-tool printers use `extruder`.
    ...(snapshot.toolTemps.length > 1 ? { toolTemps: snapshot.toolTemps.map(toTemperature) } : {}),
    fans: {
      coolingFan: snapshot.fans.coolingFan,
      chamberFan: snapshot.fans.chamberFan,
    },
    filtration: {
      mode: snapshot.filtration.mode,
      tvocLevel: snapshot.filtration.tvocLevel,
      available: snapshot.filtration.available,
    },
    settings: {
      nozzleSize: snapshot.settings.nozzleSize ?? undefined,
      filamentType: snapshot.settings.filamentType ?? undefined,
      speedOffset: snapshot.settings.speedOffset ?? undefined,
      zAxisOffset: snapshot.settings.zAxisOffset ?? undefined,
    },
    currentJob: toCurrentJob(snapshot),
    connectionStatus: 'connected',
    lastUpdate: snapshot.lastUpdate,
    ...(snapshot.cumulative
      ? {
          cumulativeStats: {
            totalPrintTime: snapshot.cumulative.totalPrintTimeMinutes,
            totalFilamentUsed: snapshot.cumulative.totalFilamentMeters,
          },
        }
      : {}),
  };
}

/**
 * Maps the snapshot's material station (native 1-based slot IDs), or null when there is none.
 * `model` lets the renderer pick the model's fixed filament palette.
 */
export function toPollingMaterialStation(
  snapshot: PrinterSnapshot,
  model?: PrinterModelId
): MaterialStationStatus | null {
  const station = snapshot.materialStation;
  if (!station) return null;
  return {
    connected: station.connected,
    slots: station.slots.map((slot) => ({
      slotId: slot.slotId,
      isEmpty: slot.isEmpty,
      materialType: slot.materialType,
      materialColor: slot.materialColor,
      isActive: slot.isActive,
    })),
    activeSlot: station.activeSlot,
    errorMessage: null,
    lastUpdate: snapshot.lastUpdate,
    ...(model ? { printerModelType: model } : {}),
  };
}

/** Empty printer status for a context that has not been read yet. */
export function createDefaultPrinterStatus(): PrinterStatus {
  return {
    state: 'Busy',
    temperatures: {
      bed: { current: 0, target: 0, isHeating: false },
      extruder: { current: 0, target: 0, isHeating: false },
    },
    fans: { coolingFan: 0, chamberFan: 0 },
    filtration: { mode: 'none', tvocLevel: 0, available: false },
    settings: {},
    currentJob: null,
    connectionStatus: 'disconnected',
    lastUpdate: new Date(),
  };
}

/** Empty material station for a context that has not been read yet. */
export function createDefaultMaterialStation(): MaterialStationStatus {
  return { connected: false, slots: [], activeSlot: null, errorMessage: null, lastUpdate: new Date() };
}
