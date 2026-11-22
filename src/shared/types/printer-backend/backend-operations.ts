/**
 * @fileoverview Printer backend operation type definitions and command interfaces.
 *
 * Provides comprehensive TypeScript types for printer backend operations including job management,
 * G-code execution, status monitoring, and feature capabilities. Defines
 * command results, and backend events for all supported printer models (AD5X, 5M, 5M Pro, generic legacy).
 * Includes model-specific job information types with rich metadata for AD5X and basic info for other models.
 *
 * Key exports:
 * - PrinterModelType: the ff-api model ID (re-export)
 * - JobStartParams/JobStartResult: Job control operations using fileName (not jobId)
 * - AD5XJobInfo/BasicJobInfo: Model-specific job metadata structures
 * - BackendCapabilities: Feature and API client availability
 * - BackendEvent: Event system for backend state changes
 */

import type { FFGcodeToolData } from '@ghosttypes/ff-api';
import type { PrinterModelType } from '../printer.js';
import type { MaterialStationStatus, PrinterFeatureSet } from './printer-features.js';

export type { PrinterModelType };

/**
 * Command execution result
 */
export interface CommandResult {
  readonly success: boolean;
  readonly data?: unknown;
  readonly error?: string;
  readonly timestamp: Date;
}

/**
 * G-code command execution result
 */
export interface GCodeCommandResult extends CommandResult {
  readonly command: string;
  readonly response?: string;
  readonly executionTime: number;
}

/**
 * Base job information interface - all models extend this
 */
export interface BaseJobInfo {
  readonly fileName: string;
  readonly printingTime: number;
}

/**
 * AD5X job information with rich metadata
 * Based on FFGcodeFileEntry from ff-5mp-api-ts
 */
export interface AD5XJobInfo extends BaseJobInfo {
  readonly toolCount?: number;
  readonly toolDatas?: FFGcodeToolData[];
  readonly totalFilamentWeight?: number;
  readonly useMatlStation?: boolean;
  readonly _type?: 'ad5x'; // Discriminator for type safety
}

/**
 * Basic job information for 5M/5M Pro models
 * Based on basic FFGcodeFileEntry format (converted from string[])
 */
export interface BasicJobInfo extends BaseJobInfo {
  // printingTime will be 0 for 5M/5M Pro models
  // Only fileName and printingTime are available - no additional properties
  readonly _type?: 'basic'; // Discriminator for type safety
}

/**
 * Job list result - uses union types for model-specific job info
 */
export interface JobListResult extends CommandResult {
  readonly jobs: readonly (AD5XJobInfo | BasicJobInfo)[];
  readonly totalCount: number;
  readonly source: 'local' | 'recent';
}

/**
 * Job start parameters - FIXED to use fileName instead of jobId
 */
export interface JobStartParams {
  readonly fileName: string; // Primary identifier - matches API parameter
  readonly leveling: boolean; // Whether to perform bed leveling before printing
  readonly startNow: boolean; // Whether to start printing immediately or just upload
  readonly filePath?: string; // For file upload operations
  readonly additionalParams?: Record<string, unknown>;
}

/**
 * Job start result - FIXED to use fileName and remove estimatedTime
 */
export interface JobStartResult extends CommandResult {
  readonly fileName: string; // Matches API behavior
  readonly started: boolean;
  // Note: estimatedTime removed - APIs only return boolean success
}

/**
 * Job operation types
 */
export type JobOperation = 'start' | 'pause' | 'resume' | 'cancel' | 'list-local' | 'list-recent';

/**
 * Job operation parameters - FIXED to use fileName instead of jobId
 */
export interface JobOperationParams {
  readonly operation: JobOperation;
  readonly fileName?: string; // Primary identifier - matches API parameter
  readonly leveling: boolean; // Whether to perform bed leveling before printing
  readonly startNow: boolean; // Whether to start printing immediately or just upload
  readonly filePath?: string; // For file upload operations
  readonly additionalParams?: Record<string, unknown>;
}

/**
 * Backend capability information
 */
export interface BackendCapabilities {
  readonly modelType: PrinterModelType;
  readonly supportedFeatures: readonly string[];
  readonly apiClients: readonly ('new' | 'legacy')[];
  readonly materialStationSupport: boolean;
  readonly dualAPISupport: boolean;
}

/**
 * Backend status information
 */
export interface BackendStatus {
  readonly initialized: boolean;
  readonly connected: boolean;
  readonly primaryClientConnected: boolean;
  readonly secondaryClientConnected: boolean;
  readonly features: PrinterFeatureSet;
  readonly capabilities: BackendCapabilities;
  readonly materialStation?: MaterialStationStatus;
  readonly lastUpdate: Date;
}

/**
 * Backend operation context
 */
export interface BackendOperationContext {
  readonly operation: string;
  readonly timestamp: Date;
  readonly printerModel: PrinterModelType;
  readonly usesNewAPI: boolean;
  readonly usesLegacyAPI: boolean;
  readonly parameters?: Record<string, unknown>;
}

/**
 * Feature stub information for disabled features
 */
export interface FeatureStubInfo {
  readonly feature: string;
  readonly printerModel: string;
  readonly reason: string;
  readonly canBeEnabled: boolean;
  readonly settingsPath?: string;
}

/**
 * Backend event types
 */
export type BackendEventType =
  | 'initialized'
  | 'connected'
  | 'disconnected'
  | 'feature-updated'
  | 'status-updated'
  | 'material-station-updated'
  | 'job-started'
  | 'job-completed'
  | 'job-cancelled'
  | 'error';

/**
 * Backend event data
 */
export interface BackendEvent {
  readonly type: BackendEventType;
  readonly timestamp: Date;
  readonly data?: unknown;
  readonly error?: string;
}
