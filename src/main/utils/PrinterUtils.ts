/**
 * @fileoverview Printer connection and display helpers.
 *
 * Model facts (PID table, families, capabilities, display names) come from ff-api
 * (`@ghosttypes/ff-api` capabilities registry). This file holds only app-level helpers:
 * family checks built on the registry, the saved-printer model migration, the reboot
 * allow-list (an app feature over SSH), connection-input helpers, error messages and display
 * formatting. Never add a PID table or a model-name switch here.
 */

import { getModelSpec, resolveModel } from '@ghosttypes/ff-api';
import type { PrinterClientType, PrinterModelType } from '@shared/types/printer.js';

/**
 * Model types that support the remote "Reboot Printer" feature.
 *
 * Reboot is delivered over the flashforge-easyssh root SSH/SFTP surface, which
 * is only provisioned on the Adventurer 5M / 5M Pro / AD5X. Creator 5 / 5 Pro
 * use a different (Klipper) SSH method that is not yet wired up, and legacy
 * printers have no SSH surface at all. Mirrored by a renderer-side guard in
 * ShellController.setRebootAvailable — keep both in sync when adding models.
 */
const REBOOT_SUPPORTED_MODEL_TYPES: ReadonlySet<PrinterModelType> = new Set([
  'adventurer-5m',
  'adventurer-5m-pro',
  'ad5x',
]);

/**
 * Whether a printer model supports the remote reboot command. Defense-in-depth:
 * the renderer also hides the menu item, but the main-process reboot handler
 * re-checks this before dispatching the SSH command.
 * @param modelType The detected (PID-derived) printer model type.
 */
export const isRebootSupportedModel = (modelType: PrinterModelType | undefined): boolean =>
  !!modelType && REBOOT_SUPPORTED_MODEL_TYPES.has(modelType);
/**
 * Resolves the model of a saved printer that predates the stored `modelType`, from its
 * saved model name (the M115 / factory model string). Uses the ff-api resolver. An
 * unrecognised name reads as `generic-legacy`.
 */
export const detectPrinterModelType = (typeName: string): PrinterModelType => {
  if (!typeName) {
    return 'generic-legacy';
  }
  const model = resolveModel({ modelName: typeName });
  return model === 'unknown' ? 'generic-legacy' : model;
};

/** True for printers with the HTTP API (dual-API and HTTP-only families). */
export const isModernModel = (modelType: PrinterModelType | undefined): boolean => {
  if (!modelType) return false;
  const family = getModelSpec(modelType).family;
  return family === 'dual-api' || family === 'http-only';
};

/** Whether a model runs HTTP-only (no legacy TCP server). From the ff-api model registry. */
export const isHttpOnlyModel = (modelType: PrinterModelType): boolean => getModelSpec(modelType).family === 'http-only';

/**
 * Check if printer supports dual API usage.
 * 5M / 5M Pro / AD5X use both the HTTP API and the TCP API. HTTP-only models (Creator 5
 * series) are modern but not dual-API.
 */
export const supportsDualAPI = (modelType: PrinterModelType): boolean => getModelSpec(modelType).family === 'dual-api';

/**
 * Get human-readable model name for UI display (from the ff-api model registry).
 */
export const getModelDisplayName = (modelType: PrinterModelType): string =>
  modelType === 'generic-legacy' || modelType === 'unknown' ? 'Legacy Printer' : getModelSpec(modelType).displayName;

/**
 * Get feature stub message for disabled features
 */
export const getFeatureStubMessage = (feature: string, modelType: PrinterModelType): string => {
  const modelName = getModelDisplayName(modelType);
  return `${feature} is not available on the ${modelName}.`;
};

/**
 * Check if feature can be overridden by user settings.
 * Only the camera has a user setting (a custom camera URL, on any printer).
 */
export const canOverrideFeature = (feature: string): boolean => feature === 'camera';

/**
 * Get settings key for feature override
 */
export const getFeatureOverrideSettingsKey = (feature: string): string | null => {
  switch (feature) {
    case 'camera':
      return 'CustomCameraEnabled';
    default:
      return null;
  }
};

/**
 * Determine client type based on printer family
 * 5M family uses "new" API, others use "legacy" API
 */
export const determineClientType = (is5MFamily: boolean): PrinterClientType => {
  return is5MFamily ? 'new' : 'legacy';
};

/**
 * Format printer name for display
 * Ensures consistent naming across the UI
 */
export const formatPrinterName = (name: string, serialNumber?: string): string => {
  if (!name || name.trim().length === 0) {
    return serialNumber ? `Printer (${serialNumber})` : 'Unknown Printer';
  }

  return name.trim();
};

/**
 * Generate a default check code
 * Used as fallback when no check code is required
 */
export const getDefaultCheckCode = (): string => {
  return '123';
};

/**
 * Get user-friendly error message for connection failures
 */
export const getConnectionErrorMessage = (error: unknown): string => {
  if (!error) {
    return 'Unknown connection error';
  }

  if (typeof error === 'string') {
    return error;
  }

  // Type guard for error objects
  if (error && typeof error === 'object') {
    const errorObj = error as Record<string, unknown>;

    if (typeof errorObj.message === 'string') {
      return errorObj.message;
    }

    // Handle specific error types
    if (errorObj.code === 'ECONNREFUSED') {
      return 'Connection refused - printer may be offline or unreachable';
    }

    if (errorObj.code === 'ETIMEDOUT') {
      return 'Connection timed out - check network connection';
    }

    if (errorObj.code === 'ENOTFOUND') {
      return 'Printer not found - check IP address';
    }
  }

  return 'Connection failed - please check printer and network settings';
};

/**
 * Check if a check code prompt is needed
 * Based on printer family and configuration
 */
export const shouldPromptForCheckCode = (
  is5MFamily: boolean,
  savedCheckCode?: string,
  forceLegacyMode: boolean = false
): boolean => {
  if (forceLegacyMode) {
    return false; // Legacy API mode doesn't need check codes
  }

  if (!is5MFamily) {
    return false; // Non-5M printers don't need check codes
  }

  // 5M printers need check code if not already saved or saved code is default/empty
  return !savedCheckCode || savedCheckCode === getDefaultCheckCode() || savedCheckCode.trim().length === 0;
};
