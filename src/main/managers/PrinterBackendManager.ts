/**
 * @fileoverview Central coordinator for printer backend operations in multi-context environment.
 *
 * Provides unified management of printer backends with support for multiple concurrent connections:
 * - Backend selection and instantiation based on printer model type
 * - Multi-context backend lifecycle management (initialization/disposal)
 * - Feature detection and capability queries for UI adaptation
 * - Job operations routing to appropriate backend (start/pause/resume/cancel)
 * - Material station operations for AD5X printers
 * - G-code command execution with client type routing
 * - Event forwarding for backend state changes
 *
 * Backends come from ff-api: `connectPrinter()` picks the family backend (dual-API, HTTP-only
 * or legacy) during connection. This manager wraps each one in a `PrinterBackendAdapter`
 * (app policy only) and keeps the context-to-backend map.
 *
 * Key exports:
 * - PrinterBackendManager class: Main backend coordinator
 * - getPrinterBackendManager(): Singleton accessor function
 *
 * The manager maintains a context-to-backend mapping, enabling independent backend operations
 * for each connected printer. All operations accept an optional contextId parameter, defaulting
 * to the active context if not provided.
 */

import type { MaterialMapping, PrinterBackend, PrinterSnapshot } from '@ghosttypes/ff-api';
import type { PrinterDetails } from '@shared/types/printer.js';
import type {
  BackendCapabilities,
  BackendStatus,
  CommandResult,
  FeatureStubInfo,
  GCodeCommandResult,
  JobListResult,
  JobOperationParams,
  JobStartResult,
  MaterialStationStatus,
  PrinterFeatureSet,
  PrinterFeatureType,
  PrinterModelType,
} from '@shared/types/printer-backend/index.js';
import { EventEmitter } from 'events';
import { getModelDisplayName } from '../utils/PrinterUtils.js';
import { getLoadingManager } from './LoadingManager.js';
import { describeBackendError, PrinterBackendAdapter } from './PrinterBackendAdapter.js';
import { getPrinterContextManager } from './PrinterContextManager.js';

/**
 * Branded type for PrinterBackendManager to ensure singleton pattern
 */
type PrinterBackendManagerBrand = { readonly __brand: 'PrinterBackendManager' };
type PrinterBackendManagerInstance = PrinterBackendManager & PrinterBackendManagerBrand;

/**
 * Options for initializing backend
 */
interface BackendInitializationOptions {
  readonly printerDetails: PrinterDetails;
  /** The connected ff-api backend from `connectPrinter()`. */
  readonly api: PrinterBackend;
}

/** Result of a status read. */
export interface PrinterStatusReadResult {
  readonly success: boolean;
  readonly snapshot?: PrinterSnapshot;
  readonly error?: string;
}

/**
 * Results from backend initialization
 */
interface BackendInitializationResult {
  readonly success: boolean;
  readonly backend?: PrinterBackendAdapter;
  readonly error?: string;
  readonly modelType?: PrinterModelType;
}

/**
 * Single coordinator for all printer backend operations
 * Manages backend selection, lifecycle, and feature queries for UI integration
 */
export class PrinterBackendManager extends EventEmitter {
  private static instance: PrinterBackendManagerInstance | null = null;

  private readonly loadingManager = getLoadingManager();
  private readonly contextManager = getPrinterContextManager();

  // Multi-context backend storage
  private readonly contextBackends = new Map<string, PrinterBackendAdapter>();
  private readonly contextPrinterDetails = new Map<string, PrinterDetails>();
  private readonly contextInitPromises = new Map<string, Promise<BackendInitializationResult>>();

  private constructor() {
    super();
    this.setupEventHandlers();
  }

  /**
   * Get singleton instance of PrinterBackendManager
   */
  public static getInstance(): PrinterBackendManagerInstance {
    if (!PrinterBackendManager.instance) {
      PrinterBackendManager.instance = new PrinterBackendManager() as PrinterBackendManagerInstance;
    }
    return PrinterBackendManager.instance;
  }

  /**
   * Setup event handlers for context and loading updates
   */
  private setupEventHandlers(): void {
    this.contextManager.on('context-updated', (contextId: string) => {
      this.handleContextUpdate(contextId);
    });

    // Monitor loading manager for UI coordination
    this.loadingManager.on('loadingStateChanged', (state: string) => {
      this.emit('loading-state-changed', state);
    });
  }

  private handleContextUpdate(contextId: string): void {
    const context = this.contextManager.getContext(contextId);
    if (!context) {
      return;
    }

    this.contextPrinterDetails.set(contextId, context.printerDetails);

    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return;
    }

    const changedKeys = backend.refreshPerPrinterSettings(context.printerDetails);
    if (changedKeys.length === 0) {
      return;
    }

    this.emit('backend-features-changed', {
      backend,
      contextId,
      changedKeys,
    });
  }

  /**
   * Initialize backend based on printer details
   * Now context-aware - requires contextId
   *
   * @param contextId - Context ID for this backend
   * @param options - Backend initialization options
   * @returns Promise resolving to initialization result
   */
  public async initializeBackend(
    contextId: string,
    options: BackendInitializationOptions
  ): Promise<BackendInitializationResult> {
    // Prevent multiple simultaneous initialization attempts for same context
    if (this.contextInitPromises.has(contextId)) {
      console.log(`Backend initialization already in progress for context ${contextId}, waiting for completion`);
      return await this.contextInitPromises.get(contextId)!;
    }

    const initPromise = this.performBackendInitialization(contextId, options);
    this.contextInitPromises.set(contextId, initPromise);

    try {
      const result = await initPromise;
      return result;
    } finally {
      this.contextInitPromises.delete(contextId);
    }
  }

  /**
   * Perform the actual backend initialization
   * Context-aware implementation
   */
  private async performBackendInitialization(
    contextId: string,
    options: BackendInitializationOptions
  ): Promise<BackendInitializationResult> {
    try {
      // Check if we had an old backend before disposal
      const hadOldBackend = this.contextBackends.has(contextId);

      // Dispose of existing backend for this context if any
      if (hadOldBackend) {
        await this.disposeContext(contextId);

        // Add delay to ensure old client cleanup completes
        // This prevents the old client's keepalive from interfering with new connection
        console.log(`PrinterBackendManager: Waiting for old backend cleanup to complete for context ${contextId}...`);
        await new Promise((resolve) => setTimeout(resolve, 500)); // 500ms delay
      }

      // Show loading state
      this.loadingManager.show({
        message: 'Initializing printer backend...',
        canCancel: false,
      });

      // ff-api resolved the model during the connection (force-legacy gives a legacy model).
      const modelType: PrinterModelType = options.api.model;

      this.loadingManager.updateMessage(`Initializing ${getModelDisplayName(modelType)} backend...`);

      // Wrap the ff-api backend with the app policy (camera settings, envelopes)
      const backend = new PrinterBackendAdapter(options.api, {
        customCameraEnabled: options.printerDetails.customCameraEnabled,
        customCameraUrl: options.printerDetails.customCameraUrl,
      });

      // Initialize the backend
      await backend.initialize();

      // Store references in context map
      this.contextBackends.set(contextId, backend);
      this.contextPrinterDetails.set(contextId, options.printerDetails);

      // Update context manager with backend reference
      this.contextManager.updateBackend(contextId, backend);

      // Setup backend event forwarding
      this.setupBackendEventForwarding(backend, contextId);

      // Success!
      this.loadingManager.showSuccess(`Backend initialized for ${getModelDisplayName(modelType)}`, 3000);

      this.emit('backend-initialized', {
        contextId,
        backend,
        modelType,
        printerDetails: options.printerDetails,
      });

      console.log(
        `PrinterBackendManager: Successfully initialized ${getModelDisplayName(modelType)} backend for context ${contextId}`
      );

      return {
        success: true,
        backend,
        modelType,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      this.loadingManager.showError(`Backend initialization failed: ${errorMessage}`, 5000);

      this.emit('backend-initialization-failed', {
        error: errorMessage,
        printerDetails: options.printerDetails,
      });

      console.error('PrinterBackendManager: Backend initialization failed:', error);

      return {
        success: false,
        error: errorMessage,
      };
    }
  }

  /**
   * Setup event forwarding from backend to manager
   * Now includes contextId for multi-context support
   */
  private setupBackendEventForwarding(backend: PrinterBackendAdapter, contextId: string): void {
    // Forward all backend events with context ID
    backend.on('backend-event', (event) => {
      this.emit('backend-event', { ...event, contextId });
    });

    // Forward specific events with context ID
    backend.on('feature-updated', (data) => {
      this.emit('feature-updated', { ...data, contextId });
    });

    backend.on('error', (event) => {
      this.emit('backend-error', { ...event, contextId });
    });

    backend.on('disconnected', () => {
      this.emit('backend-disconnected', { contextId });
    });
  }

  /**
   * Dispose of backend for a specific context
   *
   * @param contextId - Context ID to dispose
   */
  public async disposeContext(contextId: string): Promise<void> {
    const backend = this.contextBackends.get(contextId);
    if (backend) {
      try {
        const printerDetails = this.contextPrinterDetails.get(contextId);
        const printerName = printerDetails?.Name || 'unknown printer';

        console.log(`Disposing backend for context ${contextId} (${printerName})...`);

        // Remove from maps first
        this.contextBackends.delete(contextId);
        this.contextPrinterDetails.delete(contextId);

        // Update context manager
        this.contextManager.updateBackend(contextId, null);

        // Dispose the backend (this calls client.dispose())
        await backend.dispose();

        // Additional cleanup delay to ensure ff-api client internal timers stop
        await new Promise((resolve) => setTimeout(resolve, 100));

        console.log(`Backend disposed for context ${contextId} (${printerName})`);
        this.emit('backend-disposed', { contextId });
      } catch (error) {
        console.error(`Error disposing backend for context ${contextId}:`, error);
        // Clear references even if disposal fails
        this.contextBackends.delete(contextId);
        this.contextPrinterDetails.delete(contextId);
      }
    }
  }

  /**
   * Get backend instance for a specific context
   *
   * @param contextId - Context ID (required)
   * @returns Backend instance or null
   */
  public getBackendForContext(contextId: string): PrinterBackendAdapter | null {
    return this.contextBackends.get(contextId) || null;
  }

  /**
   * Get printer details for a specific context
   *
   * @param contextId - Context ID (required)
   * @returns Printer details or null
   */
  public getPrinterDetailsForContext(contextId: string): PrinterDetails | null {
    return this.contextPrinterDetails.get(contextId) || null;
  }

  /**
   * Check if backend is initialized and ready for a specific context
   *
   * @param contextId - Context ID to check
   * @returns True if backend is ready
   */
  public isBackendReady(contextId: string): boolean {
    return this.contextBackends.has(contextId);
  }

  /**
   * Check if a specific feature is available for a context
   *
   * @param contextId - Context ID
   * @param feature - Feature to check
   * @returns True if feature is available
   */
  public isFeatureAvailable(contextId: string, feature: PrinterFeatureType): boolean {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return false;
    }

    return backend.isFeatureAvailable(feature);
  }

  /**
   * Get feature stub information for UI
   *
   * @param contextId - Context ID
   * @param feature - Feature to get info for
   * @returns Feature stub info or null
   */
  public getFeatureStubInfo(contextId: string, feature: PrinterFeatureType): FeatureStubInfo | null {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        feature,
        printerModel: 'No Printer Connected',
        reason: 'No printer backend is currently initialized',
        canBeEnabled: false,
      };
    }

    return backend.getFeatureStubInfo(feature);
  }

  /**
   * Get backend status for monitoring
   *
   * @param contextId - Context ID
   * @returns Backend status or null
   */
  public getBackendStatus(contextId: string): BackendStatus | null {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return null;
    }

    return backend.getBackendStatus();
  }

  /**
   * Get backend capabilities
   *
   * @param contextId - Context ID
   * @returns Backend capabilities or null
   */
  public getBackendCapabilities(contextId: string): BackendCapabilities | null {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return null;
    }

    return backend.getCapabilities();
  }

  // Forward backend operations to context backend

  /**
   * Execute G-code command
   *
   * @param contextId - Context ID
   * @param command - G-code command to execute
   * @returns Command result
   */
  public async executeGCodeCommand(contextId: string, command: string): Promise<GCodeCommandResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        command,
        error: 'No backend initialized',
        executionTime: 0,
        timestamp: new Date(),
      };
    }

    return await backend.executeGCodeCommand(command);
  }

  /** Runs an adapter command for a context, or reports that no backend is initialized. */
  private async runOnBackend(
    contextId: string,
    action: (backend: PrinterBackendAdapter) => Promise<CommandResult>
  ): Promise<CommandResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return { success: false, error: 'No backend initialized', timestamp: new Date() };
    }
    return await action(backend);
  }

  /** Set a single tool (nozzle) target temperature on a multi-tool printer. */
  public async setToolTemperature(contextId: string, toolIndex: number, temperature: number): Promise<CommandResult> {
    return this.runOnBackend(contextId, (backend) => backend.setToolTemperature(toolIndex, temperature));
  }

  /** Turn off a single tool (nozzle) heater on a multi-tool printer. */
  public async cancelToolTemperature(contextId: string, toolIndex: number): Promise<CommandResult> {
    return this.runOnBackend(contextId, (backend) => backend.cancelToolTemperature(toolIndex));
  }

  /** Set the heated-chamber target temperature. */
  public async setChamberTemperature(contextId: string, temperature: number): Promise<CommandResult> {
    return this.runOnBackend(contextId, (backend) => backend.setChamberTemperature(temperature));
  }

  /** Turn off the heated chamber. */
  public async cancelChamberTemperature(contextId: string): Promise<CommandResult> {
    return this.runOnBackend(contextId, (backend) => backend.cancelChamberTemperature());
  }

  /**
   * Get current printer status
   *
   * @param contextId - Context ID
   * @returns The ff-api status snapshot, or the read error
   */
  public async getPrinterStatus(contextId: string): Promise<PrinterStatusReadResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return { success: false, error: 'No backend initialized' };
    }
    try {
      return { success: true, snapshot: await backend.getStatus() };
    } catch (error) {
      return { success: false, error: describeBackendError(error) };
    }
  }

  /**
   * Get list of local jobs
   *
   * @param contextId - Context ID
   * @returns Job list result
   */
  public async getLocalJobs(contextId: string): Promise<JobListResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        jobs: [],
        totalCount: 0,
        source: 'local',
        timestamp: new Date(),
      };
    }

    return await backend.getLocalJobs();
  }

  /**
   * Get list of recent jobs
   *
   * @param contextId - Context ID
   * @returns Job list result
   */
  public async getRecentJobs(contextId: string): Promise<JobListResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        jobs: [],
        totalCount: 0,
        source: 'recent',
        timestamp: new Date(),
      };
    }

    return await backend.getRecentJobs();
  }

  /**
   * Start a job
   *
   * @param contextId - Context ID
   * @param params - Job operation parameters
   * @returns Job start result
   */
  public async startJob(contextId: string, params: JobOperationParams): Promise<JobStartResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        fileName: params.fileName || '',
        started: false,
        timestamp: new Date(),
      };
    }

    return await backend.startJob(params);
  }

  /**
   * Pause current job
   *
   * @param contextId - Context ID
   * @returns Command result
   */
  public async pauseJob(contextId: string): Promise<CommandResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        timestamp: new Date(),
      };
    }

    return await backend.pauseJob();
  }

  /**
   * Resume paused job
   *
   * @param contextId - Context ID
   * @returns Command result
   */
  public async resumeJob(contextId: string): Promise<CommandResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        timestamp: new Date(),
      };
    }

    return await backend.resumeJob();
  }

  /**
   * Cancel current job
   *
   * @param contextId - Context ID
   * @returns Command result
   */
  public async cancelJob(contextId: string): Promise<CommandResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        timestamp: new Date(),
      };
    }

    return await backend.cancelJob();
  }

  /**
   * Get material station status (if supported)
   *
   * @param contextId - Context ID
   * @returns Material station status or null
   */
  public getMaterialStationStatus(contextId: string): MaterialStationStatus | null {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return null;
    }

    return backend.getMaterialStationStatus();
  }

  /**
   * Upload a file, with optional material mappings (native 1-based slot IDs), and optionally
   * start it. The ff-api backend applies the family's upload rules.
   *
   * @param contextId - Context ID
   * @param filePath - Path to file to upload
   * @param startPrint - Whether to start printing after upload
   * @param levelingBeforePrint - Whether to level before printing
   * @param materialMappings - Material mappings for multi-material prints
   * @returns Job start result
   */
  public async uploadFile(
    contextId: string,
    filePath: string,
    startPrint: boolean,
    levelingBeforePrint: boolean,
    materialMappings?: readonly MaterialMapping[]
  ): Promise<JobStartResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        fileName: '',
        started: false,
        timestamp: new Date(),
      };
    }
    return await backend.uploadFile(filePath, startPrint, levelingBeforePrint, materialMappings ?? []);
  }

  /**
   * Configure a material station slot's material and color (AD5X and Creator 5 series).
   * ff-api snaps the color to the model's palette and throws NotSupported on other models.
   *
   * @param contextId - Context ID
   * @param slot - Target slot number (1-4)
   * @param materialName - Recognized material name (e.g. "PLA")
   * @param hexRgb - Color hex (with or without leading '#')
   * @returns Command result indicating whether the printer accepted the configuration
   */
  public async configureMaterialSlot(
    contextId: string,
    slot: number,
    materialName: string,
    hexRgb: string
  ): Promise<CommandResult> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return {
        success: false,
        error: 'No backend initialized',
        timestamp: new Date(),
      };
    }

    return await backend.configureSlot(slot, materialName, hexRgb);
  }

  /**
   * Get model preview image for current print job
   * Returns base64 PNG string or null if no preview available
   *
   * @param contextId - Context ID
   * @returns Base64 PNG string or null
   */
  public async getModelPreview(contextId: string): Promise<string | null> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      throw new Error('No printer backend initialized');
    }

    return backend.getModelPreview();
  }

  /**
   * Get thumbnail image for any job file by filename
   * Returns base64 PNG string or null if no preview available
   *
   * @param contextId - Context ID
   * @param fileName - Job filename to get thumbnail for
   * @returns Base64 PNG string or null
   */
  public async getJobThumbnail(contextId: string, fileName: string): Promise<string | null> {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      throw new Error('No printer backend initialized');
    }

    return backend.getJobThumbnail(fileName);
  }

  /**
   * Get printer features for UI integration
   * Convenience method to get features from backend status
   *
   * @param contextId - Context ID
   * @returns Printer feature set or null
   */
  public getFeatures(contextId: string): PrinterFeatureSet | null {
    const backend = this.contextBackends.get(contextId);
    if (!backend) {
      return null;
    }

    return backend.getFeatures();
  }

  /**
   * Handle connection established event
   * Now requires contextId parameter
   *
   * @param contextId - Context ID for this connection
   * @param printerDetails - Printer details from connection
   * @param api - Connected ff-api backend
   */
  public async onConnectionEstablished(
    contextId: string,
    printerDetails: PrinterDetails,
    api: PrinterBackend
  ): Promise<void> {
    try {
      console.log(`PrinterBackendManager: Connection established for context ${contextId}, initializing backend...`);

      const initResult = await this.initializeBackend(contextId, { printerDetails, api });

      if (initResult.success) {
        console.log(`PrinterBackendManager: Backend successfully initialized for context ${contextId}`);
        this.emit('connection-backend-ready', {
          contextId,
          backend: initResult.backend,
          printerDetails,
        });
      } else {
        console.error(
          `PrinterBackendManager: Failed to initialize backend for context ${contextId}:`,
          initResult.error
        );
        this.emit('connection-backend-failed', {
          contextId,
          error: initResult.error,
          printerDetails,
        });
      }
    } catch (error) {
      console.error(
        `PrinterBackendManager: Error during connection backend initialization for context ${contextId}:`,
        error
      );
      this.emit('connection-backend-failed', {
        contextId,
        error: error instanceof Error ? error.message : String(error),
        printerDetails,
      });
    }
  }

  /**
   * Handle connection lost event
   * Now requires contextId parameter
   *
   * @param contextId - Context ID for the lost connection
   */
  public async onConnectionLost(contextId: string): Promise<void> {
    console.log(`PrinterBackendManager: Connection lost for context ${contextId}, disposing backend...`);

    await this.disposeContext(contextId);

    this.emit('connection-backend-disposed', { contextId });
  }

  /**
   * Cleanup and dispose of all resources
   */
  public async cleanup(): Promise<void> {
    console.log('PrinterBackendManager: Cleaning up all contexts...');

    // Dispose of all context backends
    const contextIds = Array.from(this.contextBackends.keys());
    for (const contextId of contextIds) {
      await this.disposeContext(contextId);
    }

    // Clear all maps
    this.contextBackends.clear();
    this.contextPrinterDetails.clear();
    this.contextInitPromises.clear();

    // Remove all event listeners
    this.removeAllListeners();

    // Clear singleton instance
    PrinterBackendManager.instance = null;

    console.log('PrinterBackendManager: Cleanup complete');
  }
}

/**
 * Get singleton instance of PrinterBackendManager
 */
export function getPrinterBackendManager(): PrinterBackendManagerInstance {
  return PrinterBackendManager.getInstance();
}
