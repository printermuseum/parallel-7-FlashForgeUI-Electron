/**
 * @fileoverview Printer feature capability definitions and configuration interfaces.
 *
 * The hardware capabilities of a printer come from ff-api (`PrinterCapabilities`: `available`,
 * `controllable` and a `reason` per feature). The app adds only the camera stream URLs, which
 * combine what the printer reports with the per-printer user settings (custom camera URL).
 * User settings are app settings, never capabilities.
 *
 * Key exports:
 * - PrinterFeatureSet: ff-api capabilities plus the camera URLs for one printer
 * - MaterialStationStatus: material station slot information (native 1-based slot IDs)
 * - FeatureAvailabilityResult: UI query results for feature availability
 * - CameraFeature: camera URL configuration
 * - FeatureDisableReason: User-facing explanations for unavailable features
 */

import type { PrinterCapabilities } from '@ghosttypes/ff-api';
import type { PrinterModelType } from '../printer.js';

/**
 * Printer feature types that can be available on different printer models
 */
export type PrinterFeatureType =
  | 'camera'
  | 'led-control'
  | 'filtration'
  | 'gcode-commands'
  | 'status-monitoring'
  | 'job-management'
  | 'material-station';

/**
 * Camera feature configuration
 */
export interface CameraFeature {
  readonly oemStreamUrl: string;
  readonly fallbackStreamUrl: string;
  readonly customUrl: string | null;
  readonly customEnabled: boolean;
}

/**
 * Features of one connected printer
 */
export interface PrinterFeatureSet {
  /** Hardware capabilities from ff-api (light, filtration, chamber, material station, G-code, ...). */
  readonly capabilities: PrinterCapabilities;
  /** Camera stream URLs: printer-reported, probed, or set by the user. */
  readonly camera: CameraFeature;
}

/**
 * Feature availability result for UI queries
 */
export interface FeatureAvailabilityResult {
  readonly available: boolean;
  readonly reason?: string;
  readonly requiresSettings?: boolean;
  readonly settingsKey?: string;
}

/**
 * Feature override settings from user configuration
 */
export interface FeatureOverrideSettings {
  readonly customCameraEnabled: boolean;
  readonly customCameraUrl: string;
  readonly forceLegacyMode: boolean;
}

/**
 * Material station slot information (AD5X)
 */
export interface MaterialSlotInfo {
  readonly slotId: number; // The printer's native 1-based slot ID (1, 2, 3, 4)
  readonly materialType: string | null; // Material name from API (PLA, ABS, etc)
  readonly materialColor: string | null; // Hex color string from API
  readonly isEmpty: boolean; // Inverted from API's hasFilament
}

/**
 * Complete material station status (AD5X)
 */
export interface MaterialStationStatus {
  readonly connected: boolean;
  readonly slots: readonly MaterialSlotInfo[];
  readonly activeSlot: number | null;
  readonly overallStatus: 'ready' | 'warming' | 'error' | 'disconnected';
  readonly errorMessage: string | null;
  /**
   * Printer model that owns this station, propagated to the polling layer so the
   * renderer can select the correct fixed filament palette (Creator 5 differs from
   * AD5X — see ff-api `getPaletteForModel`). Optional; absent → treat as AD5X.
   */
  readonly printerModelType?: PrinterModelType;
}

/**
 * Feature disable reason for UI feedback
 */
export interface FeatureDisableReason {
  readonly feature: PrinterFeatureType;
  readonly printerModel: string;
  readonly reason: string;
  readonly canBeOverridden: boolean;
  readonly settingsKey?: string;
}
