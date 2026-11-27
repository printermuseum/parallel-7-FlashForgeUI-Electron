/**
 * @fileoverview Connection flow orchestrator for managing printer discovery and connection workflows.
 *
 * Provides high-level coordination of printer connection operations in multi-context environment:
 * - Network discovery flow management with printer selection
 * - Direct IP connection support with check code prompts
 * - Auto-connect functionality for previously connected printers
 * - Saved printer management and connection restoration
 * - Connection state tracking and event forwarding
 * - Multi-context connection flow tracking for concurrent connections
 *
 * Key exports:
 * - ConnectionFlowManager class: Main connection orchestrator
 * - getPrinterConnectionManager(): Singleton accessor function
 *
 * The manager coordinates multiple specialized services:
 * - PrinterDiscoveryService: Network scanning and printer detection
 * - SavedPrinterService: Persistent printer storage
 * - AutoConnectService: Automatic connection on startup
 * - ConnectionStateManager: Connection state tracking
 * - DialogIntegrationService: User interaction dialogs
 * - ConnectionEstablishmentService: Low-level connection setup
 *
 * Supports concurrent connection flows with unique flow IDs and context tracking,
 * enabling multi-printer connections while maintaining proper state isolation.
 */

import type { PrinterBackend, PrinterModelId } from '@ghosttypes/ff-api';
import {
  ConnectionOptions,
  ConnectionResult,
  DiscoveredPrinter,
  PrinterClientType,
  PrinterConnectionState,
  PrinterDetails,
  SavedPrinterMatch,
  StoredPrinterDetails,
} from '@shared/types/printer.js';
import {
  isModernManualConnectType,
  type ManualConnectPrinterType,
  type ManualConnectResult,
} from '@shared/types/manual-connect.js';
import { applyPerPrinterDefaults, hasMissingDefaults } from '@shared/utils/printerSettingsDefaults.js';
import { EventEmitter } from 'events';
import { getAutoConnectService } from '../services/AutoConnectService.js';
import {
  getConnectionEstablishmentService,
  isConnectionCancelled,
} from '../services/ConnectionEstablishmentService.js';
import { getConnectionStateManager } from '../services/ConnectionStateManager.js';
import { getDebugLogService } from '../services/DebugLogService.js';
import { getDialogIntegrationService } from '../services/DialogIntegrationService.js';
import { getPrinterDiscoveryService } from '../services/PrinterDiscoveryService.js';
import { getSavedPrinterService, SavedPrinterService } from '../services/SavedPrinterService.js';
import { getThumbnailRequestQueue } from '../services/ThumbnailRequestQueue.js';
import {
  detectPrinterModelType,
  determineClientType,
  formatPrinterName,
  getConnectionErrorMessage,
  getDefaultCheckCode,
  getModelDisplayName,
  isHttpOnlyModel,
  isModernModel,
  shouldPromptForCheckCode,
} from '../utils/PrinterUtils.js';
import { getLoadingManager } from './LoadingManager.js';
import { getPrinterBackendManager } from './PrinterBackendManager.js';
import { getPrinterContextManager } from './PrinterContextManager.js';

// Input dialog options interface (matching preload.ts)
interface InputDialogOptions {
  title?: string;
  message?: string;
  defaultValue?: string;
  inputType?: 'text' | 'password' | 'hidden';
  placeholder?: string;
}

// Manual connect dialog options (matching WindowTypes.ManualConnectDialogOptions)
interface ManualConnectDialogOptions {
  title?: string;
  message?: string;
  defaultIpAddress?: string;
}

/**
 * The ff-api model ID for a manually selected printer type. Returns undefined for `legacy`,
 * which leaves the connection to be typed by the TCP probe.
 */
const getManualConnectModelId = (type: ManualConnectPrinterType): PrinterModelId | undefined =>
  isModernManualConnectType(type) ? (type as PrinterModelId) : undefined;

/**
 * Main connection flow orchestrator
 * Coordinates all services to handle the complete printer connection workflow
 */
/**
 * Connection flow state for tracking multiple concurrent flows
 */
interface ConnectionFlowState {
  flowId: string;
  contextId: string | null;
  startTime: Date;
}

export class ConnectionFlowManager extends EventEmitter {
  private readonly loadingManager = getLoadingManager();
  private readonly backendManager = getPrinterBackendManager();
  private readonly contextManager = getPrinterContextManager();
  private readonly discoveryService = getPrinterDiscoveryService();
  private readonly savedPrinterService = getSavedPrinterService();
  private readonly autoConnectService = getAutoConnectService();
  private readonly connectionStateManager = getConnectionStateManager();
  private readonly dialogService = getDialogIntegrationService();
  private readonly connectionService = getConnectionEstablishmentService();

  private inputDialogHandler: ((options: InputDialogOptions) => Promise<string | null>) | null = null;

  private manualConnectDialogHandler:
    | ((options: ManualConnectDialogOptions) => Promise<ManualConnectResult | null>)
    | null = null;

  /** Map of active connection flows for tracking concurrent connections */
  private readonly activeFlows = new Map<string, ConnectionFlowState>();

  /** Counter for generating unique flow IDs */
  private flowIdCounter = 0;

  constructor() {
    super();
    this.setupEventHandlers();
  }

  /** Setup internal event handlers and service event forwarding */
  private setupEventHandlers(): void {
    // Forward backend manager events
    this.forwardEvents(this.backendManager, [
      'backend-initialized',
      'backend-initialization-failed',
      'backend-disposed',
      'backend-error',
      'feature-updated',
      'loading-state-changed',
    ]);

    // Initialize thumbnail queue when backend is ready
    this.backendManager.on('backend-initialized', () => {
      const thumbnailQueue = getThumbnailRequestQueue();
      thumbnailQueue.initialize(this.backendManager);
      console.log('ThumbnailRequestQueue initialized with backend manager');
    });

    // Reset thumbnail queue when backend is disposed
    this.backendManager.on('backend-disposed', () => {
      const thumbnailQueue = getThumbnailRequestQueue();
      thumbnailQueue.reset();
      console.log('ThumbnailRequestQueue reset after backend disposal');
    });

    // Forward discovery service events
    this.forwardEvents(this.discoveryService, ['discovery-started', 'discovery-completed', 'discovery-failed']);

    // Forward connection state events
    this.connectionStateManager.on('state-changed', (data) => {
      this.emit('connection-state-changed', data);
    });
  }

  /** Helper to forward events from a service */
  private forwardEvents(service: EventEmitter, events: string[]): void {
    events.forEach((event) => {
      service.on(event, (...args) => {
        this.emit(event, ...args);
      });
    });
  }

  /** Set input dialog handler for check code prompts */
  public setInputDialogHandler(handler: (options: InputDialogOptions) => Promise<string | null>): void {
    this.inputDialogHandler = handler;
  }

  /** Set the handler that shows the multi-field manual connect form */
  public setManualConnectDialogHandler(
    handler: (options: ManualConnectDialogOptions) => Promise<ManualConnectResult | null>
  ): void {
    this.manualConnectDialogHandler = handler;
  }

  /** Generate unique flow ID */
  private generateFlowId(): string {
    this.flowIdCounter++;
    return `flow-${this.flowIdCounter}-${Date.now()}`;
  }

  /** Start tracking a new connection flow */
  private startFlow(contextId: string | null = null): string {
    const flowId = this.generateFlowId();
    const flowState: ConnectionFlowState = {
      flowId,
      contextId,
      startTime: new Date(),
    };
    this.activeFlows.set(flowId, flowState);
    return flowId;
  }

  /** Update flow with context ID */
  private updateFlowContext(flowId: string, contextId: string): void {
    const flow = this.activeFlows.get(flowId);
    if (flow) {
      flow.contextId = contextId;
    }
  }

  /** End flow tracking */
  private endFlow(flowId: string): void {
    this.activeFlows.delete(flowId);
  }

  /** Check if printer is currently connected */
  public isConnected(): boolean {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      return false;
    }
    return this.connectionStateManager.isConnected(activeContextId);
  }

  /** Get current connection state */
  public getConnectionState(): PrinterConnectionState {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      return {
        isConnected: false,
        printerName: undefined,
        ipAddress: undefined,
        clientType: undefined,
        isPrinting: false,
        lastConnected: new Date(),
      };
    }
    return this.connectionStateManager.getState(activeContextId);
  }

  /** Start the printer connection flow */
  public async startConnectionFlow(options: ConnectionOptions = {}): Promise<ConnectionResult> {
    try {
      // Check if already connected and warn user
      if (this.isConnected() && options.checkForActiveConnection !== false) {
        const activeContextId = this.contextManager.getActiveContextId();
        const currentDetails = activeContextId ? this.connectionStateManager.getCurrentDetails(activeContextId) : null;
        const shouldContinue = await this.dialogService.confirmDisconnectForScan(currentDetails?.Name);
        if (!shouldContinue) {
          return { success: false, error: 'User cancelled - connection in progress' };
        }

        this.loadingManager.show({ message: 'Disconnecting current printer...', canCancel: false });
        await this.disconnect();
      }

      this.emit('connection-flow-started');

      // Show loading for discovery
      this.loadingManager.show({ message: 'Scanning for printers on network...', canCancel: true });

      // Discover printers
      const discoveredPrinters = await this.discoveryService.scanNetwork();
      if (discoveredPrinters.length === 0) {
        // Check if we have saved printers for enhanced fallback
        const savedPrinterCount = this.savedPrinterService.getSavedPrinterCount();

        if (savedPrinterCount > 0) {
          // Hide discovery loading and show enhanced choice dialog
          this.loadingManager.hide();
          console.log('No printers discovered - showing enhanced fallback options');

          // Use the same enhanced fallback as auto-connect
          const lastUsedPrinter = this.savedPrinterService.getLastUsedPrinter();
          const userChoice = await this.dialogService.showAutoConnectChoiceDialog(lastUsedPrinter, savedPrinterCount);

          if (!userChoice) {
            return { success: false, error: 'Connection cancelled by user' };
          }

          // Handle user choice
          switch (userChoice) {
            case 'connect-last-used':
              if (lastUsedPrinter) {
                return await this.connectToOfflineSavedPrinter(lastUsedPrinter.SerialNumber);
              }
              return { success: false, error: 'No last used printer available' };

            case 'show-saved-printers':
              return await this.showSavedPrintersForSelection();

            case 'manual-ip':
              return await this.offerManualIPEntry();

            default:
              return { success: false, error: 'Unknown choice' };
          }
        } else {
          // No saved printers - go directly to manual IP entry
          this.loadingManager.hide();
          console.log('No printers discovered and no saved printers - offering manual IP entry');
          return await this.offerManualIPEntry();
        }
      }

      // Hide loading for user interaction
      this.loadingManager.hide();

      // Show printer selection dialog
      const selectedPrinter = await this.dialogService.showPrinterSelectionDialog(discoveredPrinters);
      if (!selectedPrinter) {
        return { success: false, error: 'No printer selected' };
      }

      // Connect to selected printer
      return await this.connectToPrinter(selectedPrinter);
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Connection failed: ${errorMessage}`, 5000);
      this.emit('connection-error', errorMessage);
      return { success: false, error: errorMessage };
    } finally {
      this.emit('connection-flow-ended');
    }
  }

  /** Connect to a specific discovered printer */
  public async connectToDiscoveredPrinter(discoveredPrinter: DiscoveredPrinter): Promise<ConnectionResult> {
    return await this.connectToPrinter(discoveredPrinter);
  }

  /** Attempt to auto-connect based on saved printer configuration */
  public async tryAutoConnect(): Promise<ConnectionResult> {
    // Check if auto-connect should be attempted
    if (!this.autoConnectService.shouldAutoConnect()) {
      return { success: false, error: 'Auto-connect disabled' };
    }

    const savedPrinterCount = this.savedPrinterService.getSavedPrinterCount();

    // No saved printers - skip auto-connect
    if (savedPrinterCount === 0) {
      console.log('No saved printers found - skipping auto-connect');
      return { success: false, error: 'No saved printer details found' };
    }

    this.loadingManager.show({ message: 'Scanning for saved printers...', canCancel: false });
    this.emit('auto-connect-discovery-started');

    try {
      // Run discovery to find all printers
      const discoveredPrinters = await this.discoveryService.scanNetwork();

      // Find matches using saved printer service
      const matches = this.savedPrinterService.findMatchingPrinters(discoveredPrinters);

      // If no matches found but we have saved printers, show auto-connect choice dialog
      if (matches.length === 0) {
        console.log('No saved printers found on network - showing auto-connect choice dialog');
        const lastUsedPrinter = this.savedPrinterService.getLastUsedPrinter();
        const savedPrinterCount = this.savedPrinterService.getSavedPrinterCount();

        this.loadingManager.hide();

        // Show auto-connect choice dialog
        const userChoice = await this.dialogService.showAutoConnectChoiceDialog(lastUsedPrinter, savedPrinterCount);

        if (!userChoice) {
          return { success: false, error: 'Auto-connect cancelled by user' };
        }

        // Handle user choice
        switch (userChoice) {
          case 'connect-last-used':
            if (lastUsedPrinter) {
              this.loadingManager.show({
                message: `Attempting direct connection to ${lastUsedPrinter.Name}...`,
                canCancel: false,
              });
              try {
                const result = await this.connectWithSavedDetails(lastUsedPrinter);
                if (result.success) {
                  console.log(`Successfully connected directly to ${lastUsedPrinter.Name}`);
                  return result;
                }
                if (result.cancelled) {
                  this.loadingManager.hide();
                  return result;
                }
                console.log(`Direct connection to ${lastUsedPrinter.Name} failed: ${result.error}`);
                this.loadingManager.showError(
                  `Direct connection to ${lastUsedPrinter.Name} failed: ${result.error}`,
                  4000
                );
                return result;
              } catch (error) {
                const errorMessage = `Direct connection to ${lastUsedPrinter.Name} failed: ${error}`;
                console.log(errorMessage);
                this.loadingManager.showError(errorMessage, 4000);
                return { success: false, error: errorMessage };
              }
            }
            return { success: false, error: 'No last used printer available' };

          case 'show-saved-printers': {
            // Create mock matches for all saved printers (they're offline)
            const allSavedPrinters = this.savedPrinterService.getSavedPrinters();
            const savedMatches = allSavedPrinters.map((savedPrinter: StoredPrinterDetails) => ({
              savedDetails: savedPrinter,
              discoveredPrinter: null, // Not discovered online
              ipAddressChanged: false,
            }));

            return await this.dialogService.showSavedPrinterSelectionDialog(savedMatches, (serialNumber) =>
              this.connectToOfflineSavedPrinter(serialNumber)
            );
          }

          case 'manual-ip':
            return await this.offerManualIPEntry();

          case 'cancel':
          default:
            return { success: false, error: 'Auto-connect cancelled by user' };
        }
      }

      // Determine auto-connect action for matched printers
      const choice = this.autoConnectService.determineAutoConnectChoice(matches);

      switch (choice.action) {
        case 'none':
          this.loadingManager.showError(choice.reason || 'No saved printers found on network', 4000);
          return { success: false, error: choice.reason };

        case 'connect':
          if (choice.selectedMatch) {
            return await this.autoConnectToMatch(choice.selectedMatch);
          }
          return { success: false, error: 'No match selected' };

        case 'select':
          this.loadingManager.hide();
          return await this.dialogService.showSavedPrinterSelectionDialog(choice.matches || [], (serialNumber) =>
            this.connectToSelectedSavedPrinter(serialNumber)
          );

        default:
          return { success: false, error: 'Unknown auto-connect action' };
      }
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Auto-connect failed: ${errorMessage}`, 4000);
      this.emit('auto-connect-failed', errorMessage);
      return { success: false, error: errorMessage };
    }
  }

  /** Disconnect from current printer with proper logout (uses active context) */
  public async disconnect(): Promise<void> {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      console.log('No active context to disconnect');
      return;
    }

    await this.disconnectContext(activeContextId);
  }

  /** Disconnect a specific printer context with proper cleanup */
  public async disconnectContext(contextId: string): Promise<void> {
    const context = this.contextManager.getContext(contextId);
    if (!context) {
      console.warn(`Cannot disconnect - context ${contextId} not found`);
      return;
    }

    const currentDetails = context.printerDetails;
    const debugLogService = getDebugLogService();

    try {
      console.log(`Starting disconnect sequence for context ${contextId}...`);

      // Log disconnection for network debugging
      if (currentDetails?.IPAddress) {
        debugLogService.logDisconnection(
          currentDetails.IPAddress,
          'User-initiated disconnect',
          true // Expected disconnect
        );
      }

      // Stop polling first
      this.emit('pre-disconnect', contextId);
      await new Promise((resolve) => setTimeout(resolve, 100));

      // Dispose the backend for this context. This closes its connections (the TCP channel
      // sends logout).
      await this.backendManager.disposeContext(contextId);

      // Update connection state
      this.connectionStateManager.setDisconnected(contextId);

      // Remove context from manager
      this.contextManager.removeContext(contextId);

      // Emit disconnected event
      this.emit('disconnected', currentDetails?.Name);
    } catch (error) {
      console.error(`Error during disconnect for context ${contextId}:`, error);
    }
  }

  /** Auto-connect to a matched saved printer */
  private async autoConnectToMatch(match: SavedPrinterMatch): Promise<ConnectionResult> {
    const { savedDetails, discoveredPrinter, ipAddressChanged } = match;

    // If discoveredPrinter is null, this printer is offline
    if (!discoveredPrinter) {
      return { success: false, error: `${savedDetails.Name} is not available on the network` };
    }

    this.loadingManager.updateMessage(`Found ${savedDetails.Name}, connecting...`);
    this.emit('auto-connect-matched', savedDetails.Name);

    try {
      if (ipAddressChanged) {
        console.log(
          `IP address changed for ${savedDetails.Name}: ${savedDetails.IPAddress} -> ${discoveredPrinter.ipAddress}`
        );
      }

      const result = await this.connectToPrinter(discoveredPrinter);

      if (result.success) {
        await this.savedPrinterService.updateLastConnected(savedDetails.SerialNumber);
        this.emit('auto-connect-succeeded', savedDetails.Name);
      } else if (!result.cancelled) {
        this.emit('auto-connect-failed', result.error || 'Unknown error');
      }

      return result;
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Auto-connect failed: ${errorMessage}`, 4000);
      this.emit('auto-connect-failed', errorMessage);
      return { success: false, error: errorMessage };
    }
  }

  /**
   * Connect to a selected printer with proper type detection and pairing.
   *
   * @param discoveredPrinter The printer to connect to
   * @param options.checkCodeOverride Check code supplied up front (manual connects
   *   collect it in the connect form, so the user must not be prompted again)
   */
  private async connectToPrinter(
    discoveredPrinter: DiscoveredPrinter,
    options: { checkCodeOverride?: string } = {}
  ): Promise<ConnectionResult> {
    // Start tracking this connection flow
    const flowId = this.startFlow();

    // Log connection attempt for network debugging
    const debugLogService = getDebugLogService();
    debugLogService.logConnectionAttempt(
      discoveredPrinter.ipAddress,
      8899, // Standard FlashForge port
      discoveredPrinter.serialNumber ? 'known' : 'discovered'
    );

    this.loadingManager.show({ message: `Connecting to ${discoveredPrinter.name}...`, canCancel: false });
    this.emit('connecting-to-printer', discoveredPrinter.name);

    try {
      // Step 1: Identify the model (discovery product ID; M115 only without one)
      this.loadingManager.updateMessage('Detecting printer type...');
      const identity = await this.connectionService.identifyPrinter(discoveredPrinter);
      if (!identity.success) {
        this.loadingManager.showError(identity.error || 'Failed to determine printer type', 4000);
        return { success: false, error: identity.error || 'Failed to determine printer type' };
      }

      // Step 2: Requirements follow from the model family
      const modelType: PrinterModelId = identity.modelId;
      const is5MFamily = isModernModel(modelType);
      const clientType = determineClientType(is5MFamily);

      this.emit('printer-type-detected', {
        typeName: identity.typeName,
        modelId: modelType,
        clientType,
      });

      // Step 3: Extract and validate printer information
      this.loadingManager.updateMessage('Processing printer details...');
      const printerName = identity.name || discoveredPrinter.name;
      let serialNumber = discoveredPrinter.serialNumber || identity.serialNumber || '';

      // Fallback for serial number if still missing
      if (!serialNumber || serialNumber.trim() === '') {
        console.warn('No serial number available, generating fallback');
        serialNumber = `Unknown-${Date.now()}`;
      }

      // Check if printer already exists to preserve per-printer settings
      const existingPrinter = this.savedPrinterService.getSavedPrinter(serialNumber);
      // HTTP-only models (Creator 5 / 5 Pro) have no legacy TCP server, so a stale
      // forceLegacyMode flag on the saved record (e.g. saved as legacy under an
      // older build) must be ignored — honoring it routes the connection to the
      // dead port 8899 and hangs. Coerce it off and heal the saved record below.
      const forceLegacyMode = isHttpOnlyModel(modelType) ? false : (existingPrinter?.forceLegacyMode ?? false);

      // Step 4: Handle check code requirements
      let checkCode = getDefaultCheckCode();
      const savedCheckCode = existingPrinter?.CheckCode ?? this.savedPrinterService.getSavedCheckCode(serialNumber);

      if (options.checkCodeOverride) {
        console.log('Using check code supplied with the connection request');
        checkCode = options.checkCodeOverride;
      } else if (savedCheckCode) {
        console.log('Using saved check code for known printer:', printerName);
        checkCode = savedCheckCode;
      } else if (shouldPromptForCheckCode(is5MFamily, undefined, forceLegacyMode)) {
        this.loadingManager.hide();

        const promptedCheckCode = await this.promptForCheckCode(printerName);
        if (!promptedCheckCode) {
          this.loadingManager.showError('Printer pairing cancelled', 2000);
          return { success: false, error: 'Connection cancelled by user' };
        }
        checkCode = promptedCheckCode;

        this.loadingManager.show({ message: 'Establishing connection with pairing code...', canCancel: false });
      }

      // Update the discoveredPrinter object with the correct information for connection establishment
      const updatedDiscoveredPrinter: DiscoveredPrinter = {
        ...discoveredPrinter,
        name: printerName,
        serialNumber: serialNumber,
        commandPort: discoveredPrinter.commandPort,
        eventPort: discoveredPrinter.eventPort,
      };

      console.log('Final printer details for connection:', {
        originalName: discoveredPrinter.name,
        finalName: printerName,
        originalSerial: discoveredPrinter.serialNumber,
        finalSerial: serialNumber,
        ipAddress: discoveredPrinter.ipAddress,
      });

      // Step 5: Connect through ff-api (verifies the check code, picks the family backend)
      this.loadingManager.updateMessage('Establishing final connection...');
      const backend = await this.connectionService.establishFinalConnection(updatedDiscoveredPrinter, modelType, {
        checkCode,
        forceLegacyMode,
      });
      // The connected backend is the authority on the model (it re-reads the PID on /detail).
      const resolvedModelType: PrinterModelId = backend.model;

      // Step 6: Save printer details
      this.loadingManager.updateMessage('Saving printer details...');

      console.log(
        '[ConnectionFlow] Existing printer check for',
        serialNumber,
        ':',
        existingPrinter ? 'found' : 'not found'
      );

      // Spread existing settings first, then override with current connection details
      // This preserves all per-printer settings (camera, RTSP, LEDs, FPS overlay, etc.)
      // Apply defaults for any missing per-printer settings using centralized utility
      const printerDetails: PrinterDetails = applyPerPrinterDefaults({
        // Spread all existing per-printer settings (preserves user preferences)
        ...existingPrinter,
        // Override core connection fields with current values
        Name: formatPrinterName(printerName, serialNumber),
        IPAddress: discoveredPrinter.ipAddress,
        SerialNumber: serialNumber,
        CheckCode: checkCode,
        ClientType: backend.family === 'legacy' ? 'legacy' : 'new',
        printerModel: getModelDisplayName(resolvedModelType),
        modelType: resolvedModelType,
        commandPort: updatedDiscoveredPrinter.commandPort,
        httpPort: updatedDiscoveredPrinter.eventPort,
      });

      console.log('[ConnectionFlow] Final printer details to save:', printerDetails);

      await this.savedPrinterService.savePrinter(printerDetails);

      // Update last connected timestamp
      await this.savedPrinterService.updateLastConnected(printerDetails.SerialNumber);

      // Step 7: Create printer context
      this.loadingManager.updateMessage('Creating printer context...');
      const contextId = this.contextManager.createContext(printerDetails);
      this.updateFlowContext(flowId, contextId);
      console.log(`Created context ${contextId} for printer ${printerDetails.Name}`);

      // Step 8: Update connection state for this context
      this.connectionStateManager.setConnected(contextId, printerDetails, backend);

      // Step 9: Initialize backend for this context
      await this.backendManager.initializeBackend(contextId, { printerDetails, api: backend });

      // Step 10: Switch to the new context
      this.contextManager.switchContext(contextId);
      console.log(`Switched to context ${contextId}`);

      this.loadingManager.showSuccess(`Connected to ${printerDetails.Name} at ${printerDetails.IPAddress}`, 4000);
      this.emit('connected', printerDetails);

      // Log successful connection for network debugging
      debugLogService.logConnectionSuccess(printerDetails.IPAddress, 8899, printerDetails.Name);

      // End flow tracking
      this.endFlow(flowId);

      return {
        success: true,
        printerDetails,
        clientInstance: backend,
      };
    } catch (error) {
      // End flow tracking on error
      this.endFlow(flowId);

      if (isConnectionCancelled(error)) {
        this.loadingManager.hide();
        console.log(`[ConnectionFlow] Connection to ${discoveredPrinter.ipAddress} cancelled`);
        return { success: false, cancelled: true, error: 'Connection cancelled' };
      }

      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Connection failed: ${errorMessage}`, 5000);
      this.emit('connection-failed', errorMessage);

      // Log connection failure for network debugging
      debugLogService.logConnectionFailure(
        discoveredPrinter.ipAddress,
        8899,
        errorMessage,
        error instanceof Error ? error : undefined
      );

      return { success: false, error: errorMessage };
    }
  }

  /** Connect to a saved printer selected from the list */
  private async connectToSelectedSavedPrinter(selectedSerial: string): Promise<ConnectionResult> {
    try {
      this.loadingManager.show({ message: 'Locating printer on network...', canCancel: false });
      const discoveredPrinters = await this.discoveryService.scanNetwork();

      const savedPrinter = this.savedPrinterService.getSavedPrinter(selectedSerial);
      const discoveredPrinter = savedPrinter
        ? SavedPrinterService.findDiscoveredPrinter(savedPrinter, discoveredPrinters)
        : discoveredPrinters.find((p) => p.serialNumber === selectedSerial);

      if (!discoveredPrinter) {
        if (savedPrinter) {
          this.loadingManager.showError(`${savedPrinter.Name} is not available on the network`, 4000);
        }
        return { success: false, error: 'Selected printer not found on network' };
      }

      return await this.connectToPrinter(discoveredPrinter);
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Connection failed: ${errorMessage}`, 4000);
      return { success: false, error: errorMessage };
    }
  }

  /** Connect to an offline saved printer using saved details directly */
  private async connectToOfflineSavedPrinter(selectedSerial: string): Promise<ConnectionResult> {
    try {
      const savedPrinter = this.savedPrinterService.getSavedPrinter(selectedSerial);
      if (!savedPrinter) {
        return { success: false, error: 'Saved printer not found' };
      }

      this.loadingManager.show({
        message: `Connecting to ${savedPrinter.Name} at ${savedPrinter.IPAddress}...`,
        canCancel: false,
      });

      // Try to connect using saved details
      const result = await this.connectWithSavedDetails(savedPrinter);

      if (result.success) {
        await this.savedPrinterService.updateLastConnected(selectedSerial);
      }

      return result;
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Connection failed: ${errorMessage}`, 4000);
      return { success: false, error: errorMessage };
    }
  }

  /** Offer manual printer entry to the user */
  private async offerManualIPEntry(): Promise<ConnectionResult> {
    if (!this.manualConnectDialogHandler) {
      return {
        success: false,
        error: 'Manual connection not available - manual connect dialog handler not set',
      };
    }

    try {
      const details = await this.manualConnectDialogHandler({
        title: 'Manual Printer Connection',
        message: "No printers found on network. Enter your printer's details manually:",
      });

      if (!details) {
        return { success: false, error: 'Manual connection cancelled' };
      }

      return await this.connectDirectlyToIP(details);
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Manual connection failed: ${errorMessage}`, 4000);
      return { success: false, error: errorMessage };
    }
  }

  /**
   * Connect directly to a manually entered printer.
   *
   * Accepts either a bare IP string (legacy callers — the printer is TCP-probed as
   * before) or the full details collected by the manual connect dialog. When a
   * modern printer type is named, its product ID is passed through so the flow
   * types the printer from that ID and skips the legacy TCP probe entirely — which
   * is also why the serial number has to come from the user in that case.
   */
  public async connectDirectlyToIP(target: string | ManualConnectResult): Promise<ConnectionResult> {
    const details: ManualConnectResult =
      typeof target === 'string' ? { ipAddress: target, printerType: 'legacy' } : target;
    const { ipAddress, printerType, serialNumber, checkCode } = details;

    try {
      this.loadingManager.show({ message: `Connecting to printer at ${ipAddress}...`, canCancel: false });

      // A named modern model is passed as its ff-api model ID, so the connection flow
      // does not probe it over TCP. Legacy (and bare-IP) connections carry no model and
      // are still probed.
      const modelId = getManualConnectModelId(printerType);

      const mockDiscoveredPrinter: DiscoveredPrinter = {
        name: `Printer at ${ipAddress}`, // Temporary name, replaced once identified
        ipAddress,
        // Modern printers skip the probe, so the serial cannot be recovered
        // automatically — it comes from the connect form. Legacy connects leave it
        // blank and take it from the probe.
        serialNumber: serialNumber ?? '',
        model: undefined,
        modelId,
      };

      console.log('Starting direct connection to:', { ipAddress, printerType, modelId });

      // Use the standard connection flow which will:
      // 1. Type the printer (from the model ID, or the TCP probe when absent)
      // 2. Resolve the final name and serial number
      // 3. Establish the final connection with the correct details
      return await this.connectToPrinter(mockDiscoveredPrinter, { checkCodeOverride: checkCode });
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      console.error('Direct IP connection failed:', error);
      this.loadingManager.showError(`Direct connection failed: ${errorMessage}`, 4000);
      return { success: false, error: errorMessage };
    }
  }

  /** Show saved printers for manual selection */
  private async showSavedPrintersForSelection(): Promise<ConnectionResult> {
    try {
      // Find all saved printers and create mock matches (they're not online)
      const allSavedPrinters = this.savedPrinterService.getSavedPrinters();
      const savedMatches = allSavedPrinters.map((savedPrinter: StoredPrinterDetails) => ({
        savedDetails: savedPrinter,
        discoveredPrinter: null, // Not discovered online
        ipAddressChanged: false,
      }));

      return await this.dialogService.showSavedPrinterSelectionDialog(savedMatches, (serialNumber) =>
        this.connectToOfflineSavedPrinter(serialNumber)
      );
    } catch (error) {
      const errorMessage = getConnectionErrorMessage(error);
      this.loadingManager.showError(`Failed to show saved printers: ${errorMessage}`, 4000);
      return { success: false, error: errorMessage };
    }
  }

  /** Connect using saved printer details */
  public async connectWithSavedDetails(details: PrinterDetails): Promise<ConnectionResult> {
    // Start tracking this connection flow
    const flowId = this.startFlow();

    try {
      // Ensure per-printer settings have defaults using centralized utility
      let detailsWithDefaults: PrinterDetails = applyPerPrinterDefaults(details);

      // If we added defaults, save them back to printer_details.json
      if (hasMissingDefaults(details)) {
        await this.savedPrinterService.savePrinter(detailsWithDefaults);
        console.log(`Initialized default per-printer settings for ${detailsWithDefaults.Name}`);
      }

      // Saved printers store the resolved model. Older saves only have the model name.
      const savedModel: PrinterModelId =
        detailsWithDefaults.modelType ?? detectPrinterModelType(detailsWithDefaults.printerModel);

      // Create a mock discovered printer for connection establishment
      const discoveredPrinter: DiscoveredPrinter = {
        name: detailsWithDefaults.Name,
        ipAddress: detailsWithDefaults.IPAddress,
        serialNumber: detailsWithDefaults.SerialNumber,
        model: detailsWithDefaults.printerModel,
        modelId: savedModel,
        commandPort: detailsWithDefaults.commandPort,
        eventPort: detailsWithDefaults.httpPort,
      };

      // The service drops force-legacy for HTTP-only models (they have no TCP server).
      const backend = await this.connectionService.establishFinalConnection(discoveredPrinter, savedModel, {
        checkCode: detailsWithDefaults.CheckCode,
        forceLegacyMode: detailsWithDefaults.forceLegacyMode ?? false,
      });

      // Keep the stored model current (an old save, or a model the PID corrected).
      if (!detailsWithDefaults.forceLegacyMode && backend.model !== detailsWithDefaults.modelType) {
        detailsWithDefaults = {
          ...detailsWithDefaults,
          modelType: backend.model,
          printerModel: getModelDisplayName(backend.model),
        };
        await this.savedPrinterService.savePrinter(detailsWithDefaults);
      }

      // Create printer context
      const contextId = this.contextManager.createContext(detailsWithDefaults);
      this.updateFlowContext(flowId, contextId);
      console.log(`Created context ${contextId} for saved printer ${details.Name}`);

      // Update connection state for this context
      this.connectionStateManager.setConnected(contextId, detailsWithDefaults, backend);

      // Initialize backend for this context
      await this.backendManager.initializeBackend(contextId, { printerDetails: detailsWithDefaults, api: backend });

      // Switch to the new context
      this.contextManager.switchContext(contextId);
      console.log(`Switched to context ${contextId}`);

      this.emit('connected', detailsWithDefaults);

      // End flow tracking
      this.endFlow(flowId);

      return {
        success: true,
        printerDetails: detailsWithDefaults,
        clientInstance: backend,
      };
    } catch (error) {
      // End flow tracking on error
      this.endFlow(flowId);

      if (isConnectionCancelled(error)) {
        console.log(`[ConnectionFlow] Connection to ${details.Name} cancelled`);
        return { success: false, cancelled: true, error: 'Connection cancelled' };
      }

      const errorMessage = getConnectionErrorMessage(error);
      this.emit('auto-connect-failed', errorMessage);

      return { success: false, error: errorMessage };
    }
  }

  /** Prompt user for check code using input dialog */
  private async promptForCheckCode(printerName: string): Promise<string | null> {
    if (!this.inputDialogHandler) {
      console.error('Input dialog handler not set - cannot prompt for check code');
      return null;
    }

    try {
      const checkCode = await this.inputDialogHandler({
        title: 'Printer Pairing',
        message: `Please enter the pairing code (check code) for ${printerName}:`,
        defaultValue: '',
        inputType: 'text',
        placeholder: 'Enter check code...',
      });

      return checkCode;
    } catch (error) {
      console.error('Error prompting for check code:', error);
      return null;
    }
  }

  /** Public discovery method for UI */
  public async discoverPrinters(): Promise<DiscoveredPrinter[]> {
    return await this.discoveryService.scanNetwork();
  }

  /** Get the ff-api backend of the active context */
  public getCurrentBackend(): PrinterBackend | null {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      return null;
    }
    return this.connectionStateManager.getBackend(activeContextId);
  }

  /** Get current printer details */
  public getCurrentDetails(): PrinterDetails | null {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      return null;
    }
    return this.connectionStateManager.getCurrentDetails(activeContextId);
  }

  /** Get backend manager instance */
  public getBackendManager() {
    return this.backendManager;
  }

  /** Check if backend is ready */
  public isBackendReady(): boolean {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      return false;
    }
    return this.backendManager.isBackendReady(activeContextId);
  }

  /** Clear saved printer details */
  public async clearSavedDetails(): Promise<void> {
    this.savedPrinterService.clearAllPrinters();
    this.emit('saved-details-cleared');
  }

  /** Get connection status as formatted string */
  public getConnectionStatus(): string {
    const activeContextId = this.contextManager.getActiveContextId();
    if (!activeContextId) {
      return 'Disconnected';
    }
    return this.connectionStateManager.getConnectionStatus(activeContextId);
  }

  /**
   * Connect to printers using saved printer details with discovery-based IP update
   *
   * For headless mode: Discovers printers on network, matches by serial number,
   * updates IPs if changed, connects with saved check codes.
   *
   * @param savedPrinters Array of saved printer details to connect to
   * @returns Array of successfully connected contexts with their IDs and printer details
   */
  public async connectHeadlessFromSaved(
    savedPrinters: PrinterDetails[]
  ): Promise<{ contextId: string; printer: PrinterDetails }[]> {
    const connectedContexts: { contextId: string; printer: PrinterDetails }[] = [];

    try {
      // Step 1: Discover all printers on network
      console.log('[Headless] Scanning network for printers...');
      const discoveredPrinters = await this.discoveryService.scanNetwork();
      console.log(`[Headless] Found ${discoveredPrinters.length} printer(s) on network`);

      // Step 2: Match each saved printer against discovered printers by serial number
      for (const savedPrinter of savedPrinters) {
        try {
          console.log(`[Headless] Attempting to connect to ${savedPrinter.Name} (${savedPrinter.SerialNumber})`);

          // Find the discovered printer (serial number; IP or name for legacy printers)
          const discoveredMatch = SavedPrinterService.findDiscoveredPrinter(savedPrinter, discoveredPrinters);

          let updatedPrinterDetails = savedPrinter;

          // Step 3: Update saved network coordinates when discovery reports changes
          const ipChanged = discoveredMatch ? discoveredMatch.ipAddress !== savedPrinter.IPAddress : false;
          const commandPortChanged =
            discoveredMatch &&
            discoveredMatch.commandPort !== undefined &&
            discoveredMatch.commandPort !== savedPrinter.commandPort;
          const httpPortChanged =
            discoveredMatch &&
            discoveredMatch.eventPort !== undefined &&
            discoveredMatch.eventPort !== savedPrinter.httpPort;

          if (discoveredMatch && (ipChanged || commandPortChanged || httpPortChanged)) {
            if (ipChanged) {
              console.log(
                `[Headless] IP changed for ${savedPrinter.Name}: ${savedPrinter.IPAddress} -> ${discoveredMatch.ipAddress}`
              );
            }
            updatedPrinterDetails = {
              ...savedPrinter,
              IPAddress: discoveredMatch.ipAddress,
              commandPort: discoveredMatch.commandPort,
              httpPort: discoveredMatch.eventPort,
            };
            // Save updated network coordinates
            await this.savedPrinterService.savePrinter(updatedPrinterDetails);
          }

          // Step 4: Connect using saved details (or updated IP)
          const result = await this.connectWithSavedDetails(updatedPrinterDetails);

          if (result.success && result.printerDetails) {
            // Update last connected timestamp
            await this.savedPrinterService.updateLastConnected(result.printerDetails.SerialNumber);

            // Get the active context ID (connectWithSavedDetails switches to the new context)
            const contextId = this.contextManager.getActiveContextId();
            if (contextId) {
              connectedContexts.push({
                contextId,
                printer: result.printerDetails,
              });
              console.log(`[Headless] Successfully connected to ${result.printerDetails.Name}`);
            } else {
              console.error(`[Headless] Connection succeeded but no active context found for ${savedPrinter.Name}`);
            }
          } else if (result.cancelled) {
            console.log(`[Headless] Connection to ${savedPrinter.Name} cancelled`);
          } else {
            console.error(`[Headless] Failed to connect to ${savedPrinter.Name}: ${result.error}`);
          }
        } catch (error) {
          console.error(`[Headless] Error connecting to ${savedPrinter.Name}:`, error);
        }
      }

      return connectedContexts;
    } catch (error) {
      console.error('[Headless] Discovery or connection failed:', error);
      return connectedContexts;
    }
  }

  /**
   * Connect directly to printers using explicit IP, type, and check code
   *
   * For headless mode: Bypasses discovery, connects directly with provided specifications.
   *
   * @param printerSpecs Array of printer specifications (IP, type, check code)
   * @returns Array of successfully connected contexts with their IDs
   */
  public async connectHeadlessDirect(
    printerSpecs: Array<{
      ip: string;
      type: PrinterClientType;
      checkCode?: string;
      modelId?: PrinterModelId;
      serialNumber?: string;
    }>
  ): Promise<{ contextId: string; ip: string }[]> {
    const connectedContexts: { contextId: string; ip: string }[] = [];

    for (const spec of printerSpecs) {
      try {
        console.log(`[Headless] Connecting directly to ${spec.ip} (${spec.type})`);

        // Create mock discovered printer. A model hint (from a creator-5 / creator-5-pro
        // TYPE token) names the model, so no TCP probe runs for the HTTP-only Creator 5
        // series, which cannot answer it.
        const flowId = this.startFlow();

        const mockDiscoveredPrinter: DiscoveredPrinter = {
          name: `Printer at ${spec.ip}`,
          ipAddress: spec.ip,
          // Supplied for models that skip the probe; otherwise resolved by it
          serialNumber: spec.serialNumber ?? '',
          model: undefined,
          modelId: spec.modelId,
        };

        const identity = await this.connectionService.identifyPrinter(mockDiscoveredPrinter);
        if (!identity.success) {
          console.error(`[Headless] Failed to identify ${spec.ip}: ${identity.error}`);
          this.endFlow(flowId);
          continue;
        }

        const printerName = identity.name || `Printer at ${spec.ip}`;
        const serialNumber = spec.serialNumber || identity.serialNumber || `Unknown-${Date.now()}`;

        // Preserve existing saved printer settings if available
        const existingPrinter = this.savedPrinterService.getSavedPrinter(serialNumber);

        // Use explicit check code, fallback to saved value, then default
        const checkCode = spec.checkCode || existingPrinter?.CheckCode || getDefaultCheckCode();
        // A "legacy" spec never uses the HTTP API, whatever the probe reports.
        const forceLegacyMode = spec.type === 'legacy' || (existingPrinter?.forceLegacyMode ?? false);

        const updatedDiscoveredPrinter: DiscoveredPrinter = {
          name: printerName,
          ipAddress: spec.ip,
          serialNumber,
          model: identity.typeName,
          modelId: identity.modelId,
        };

        let backend: PrinterBackend;
        try {
          backend = await this.connectionService.establishFinalConnection(updatedDiscoveredPrinter, identity.modelId, {
            checkCode,
            forceLegacyMode: forceLegacyMode && isModernModel(identity.modelId),
          });
        } catch (error) {
          if (isConnectionCancelled(error)) {
            console.log(`[Headless] Connection to ${spec.ip} cancelled`);
          } else {
            console.error(`[Headless] Failed to establish connection to ${spec.ip}:`, error);
          }
          this.endFlow(flowId);
          continue;
        }

        // The backend resolved the model from the printer itself (PID on /detail).
        const resolvedModelType: PrinterModelId = backend.model;

        // Save printer details - spread existing settings to preserve all per-printer preferences
        // Apply defaults for any missing per-printer settings using centralized utility
        const printerDetails: PrinterDetails = applyPerPrinterDefaults({
          // Spread all existing per-printer settings (preserves user preferences)
          ...existingPrinter,
          // Override core connection fields with current values
          Name: formatPrinterName(printerName, serialNumber),
          IPAddress: spec.ip,
          SerialNumber: serialNumber,
          CheckCode: checkCode,
          ClientType: backend.family === 'legacy' ? 'legacy' : 'new',
          printerModel: getModelDisplayName(resolvedModelType),
          modelType: resolvedModelType,
          commandPort: updatedDiscoveredPrinter.commandPort,
          httpPort: updatedDiscoveredPrinter.eventPort,
        });

        await this.savedPrinterService.savePrinter(printerDetails);
        await this.savedPrinterService.updateLastConnected(serialNumber);

        // Create printer context
        const contextId = this.contextManager.createContext(printerDetails);
        this.updateFlowContext(flowId, contextId);

        // Update connection state
        this.connectionStateManager.setConnected(contextId, printerDetails, backend);

        // Initialize backend
        await this.backendManager.initializeBackend(contextId, { printerDetails, api: backend });

        // Ensure this context becomes active so WebUI routes operate correctly
        this.contextManager.switchContext(contextId);
        console.log(`[Headless] Switched active context to ${contextId}`);

        connectedContexts.push({ contextId, ip: spec.ip });
        console.log(`[Headless] Successfully connected to ${printerName} at ${spec.ip}`);

        this.endFlow(flowId);
      } catch (error) {
        console.error(`[Headless] Error connecting to ${spec.ip}:`, error);
      }
    }

    return connectedContexts;
  }

  /** Dispose of resources */
  public async dispose(): Promise<void> {
    await this.disconnect();
    await this.backendManager.cleanup();
    this.removeAllListeners();
  }
}

// Export singleton instance
let connectionFlowManager: ConnectionFlowManager | null = null;

export const getConnectionFlowManager = (): ConnectionFlowManager => {
  if (!connectionFlowManager) {
    connectionFlowManager = new ConnectionFlowManager();
  }
  return connectionFlowManager;
};

export const getPrinterConnectionManager = getConnectionFlowManager;
