/**
 * @fileoverview Service for identifying printers and establishing connections through ff-api.
 *
 * ff-api (`@ghosttypes/ff-api`) owns the connection: `connectPrinter()` verifies the serial
 * number and check code, resolves the model and returns the family backend (dual-API,
 * HTTP-only or legacy). This service adds the app steps around it:
 * - Identification before pairing: the model comes from the discovery product ID. Only a
 *   printer with no product ID gets an unauthenticated TCP M115 probe, which also reports the
 *   serial number for dual-API printers added by IP.
 * - App policy: the force-legacy setting is ignored for HTTP-only printers (they have no TCP
 *   server).
 * - A time limit and cancellation for the final connection. Both abort `connectPrinter` through
 *   its `signal` option, so ff-api closes every connection the attempt opened and the printer's
 *   TCP control lock is released. A cancelled attempt rejects with `ConnectionCancelledError`.
 *
 * Key exports:
 * - ConnectionEstablishmentService class
 * - getConnectionEstablishmentService(): Singleton accessor
 */

import {
  ConnectAbortedError,
  connectPrinter,
  FlashForgeClient,
  getModelSpec,
  modelFromMachineType,
  modelFromPid,
  type PrinterBackend,
  type PrinterModelId,
  resolveModel,
} from '@ghosttypes/ff-api';
import { EventEmitter } from 'events';
import type { DiscoveredPrinter, PrinterIdentification } from '@shared/types/printer.js';
import { getConnectionErrorMessage, getModelDisplayName, isModernModel } from '../utils/PrinterUtils.js';

/** Time limit for one final connection attempt, including the legacy TCP probes. */
export const FINAL_CONNECTION_TIMEOUT_MS = 45_000;

/** Settings that shape the final connection. */
export interface FinalConnectionOptions {
  readonly checkCode: string;
  readonly forceLegacyMode: boolean;
  /** Cancels the attempt. The call then rejects with `ConnectionCancelledError`. */
  readonly signal?: AbortSignal;
  /** Time limit for the attempt. Default `FINAL_CONNECTION_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/**
 * The connection attempt was cancelled (by the caller's signal or by
 * `cancelPendingConnections()`). This is not a failure: do not show it as an error.
 */
export class ConnectionCancelledError extends Error {
  public override readonly name = 'ConnectionCancelledError';

  constructor(message = 'The connection attempt was cancelled.') {
    super(message);
  }
}

/** True for a cancelled connection attempt (app or ff-api cancel error). */
export const isConnectionCancelled = (error: unknown): boolean =>
  error instanceof ConnectionCancelledError || error instanceof ConnectAbortedError;

/**
 * Service responsible for identifying printers and establishing connections
 */
export class ConnectionEstablishmentService extends EventEmitter {
  private static instance: ConnectionEstablishmentService | null = null;

  /** Abort controllers of the final connection attempts that are in progress. */
  private readonly pendingConnections = new Set<AbortController>();

  private constructor() {
    super();
  }

  /**
   * Get singleton instance of ConnectionEstablishmentService
   */
  public static getInstance(): ConnectionEstablishmentService {
    if (!ConnectionEstablishmentService.instance) {
      ConnectionEstablishmentService.instance = new ConnectionEstablishmentService();
    }
    return ConnectionEstablishmentService.instance;
  }

  /**
   * Identify the printer model before the final connection.
   *
   * The discovery product ID (or the model ff-api discovery resolved from it) names the
   * model with no network round trip. A dual-API printer without a serial number, and any
   * printer without a product ID, get one TCP M115 probe. An Adventurer 3 answers M115 in a
   * format the generic probe cannot read; that case returns `unknown` with success, and the
   * ff-api legacy connect identifies it.
   */
  public async identifyPrinter(printer: DiscoveredPrinter, timeout = 10000): Promise<PrinterIdentification> {
    const known: PrinterModelId | undefined =
      modelFromPid(printer.productId) ??
      (printer.modelId && printer.modelId !== 'unknown' ? printer.modelId : undefined);

    if (known) {
      const family = getModelSpec(known).family;
      const needsSerialProbe = family === 'dual-api' && !printer.serialNumber;
      if (!needsSerialProbe) {
        const typeName = getModelDisplayName(known);
        this.emit('printer-type-detected', { typeName, modelId: known });
        return { success: true, modelId: known, typeName, name: printer.name };
      }
    }

    const probe = await this.probeM115(printer, timeout);
    if (!probe) {
      if (known) {
        return {
          success: false,
          modelId: known,
          typeName: getModelDisplayName(known),
          error: 'The printer did not report its serial number. Enter it in the Add Printer form.',
        };
      }
      // No answer the generic parser could read. The ff-api legacy connect probes again with
      // the Adventurer 3 client and reports a plain error when nothing answers.
      return { success: true, modelId: 'unknown', typeName: 'Legacy Printer' };
    }

    const modelId = known ?? this.modelFromTypeName(probe.typeName);
    const typeName = modelId === 'generic-legacy' ? probe.typeName || 'Legacy Printer' : getModelDisplayName(modelId);
    this.emit('printer-type-detected', { typeName, modelId });
    return {
      success: true,
      modelId,
      typeName,
      name: probe.name || undefined,
      serialNumber: probe.serialNumber || undefined,
    };
  }

  /**
   * Model from an M115 machine type. Modern types ("Adventurer 5M Pro") resolve through the
   * ff-api name resolver; legacy types through its machine-type resolver.
   */
  private modelFromTypeName(typeName: string): PrinterModelId {
    const byName = resolveModel({ modelName: typeName });
    if (isModernModel(byName)) return byName;
    return modelFromMachineType(typeName);
  }

  /** One unauthenticated M115 probe over the TCP channel. Returns null on any failure. */
  private async probeM115(
    printer: DiscoveredPrinter,
    timeout: number
  ): Promise<{ typeName: string; name: string; serialNumber: string } | null> {
    const client = new FlashForgeClient(printer.ipAddress, {
      ...(printer.commandPort !== undefined ? { port: printer.commandPort } : {}),
      autoConnect: false,
    });
    try {
      const ok = await Promise.race([
        client.initControl(),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeout)),
      ]);
      if (!ok) return null;
      const info = await client.getPrinterInfo();
      if (!info || !info.TypeName) return null;
      return { typeName: info.TypeName, name: info.Name, serialNumber: info.SerialNumber };
    } catch (error) {
      console.warn(`[Connection] M115 probe failed for ${printer.ipAddress}: ${getConnectionErrorMessage(error)}`);
      return null;
    } finally {
      await client.dispose();
    }
  }

  /**
   * Cancels every final connection attempt in progress (for example at shutdown). ff-api closes
   * the connections each attempt opened. Returns the number of cancelled attempts.
   */
  public cancelPendingConnections(): number {
    const count = this.pendingConnections.size;
    for (const controller of this.pendingConnections) {
      controller.abort();
    }
    return count;
  }

  /**
   * Establish the final connection through ff-api.
   *
   * The attempt has a time limit (`options.timeoutMs`). When the limit expires, or when the
   * attempt is cancelled, `connectPrinter` is aborted through its `signal` option. ff-api then
   * closes every connection it opened, which releases the printer's TCP control lock.
   *
   * @param modelId Model from identification; `unknown` lets ff-api resolve it.
   * @throws ConnectionCancelledError when the attempt was cancelled.
   * @throws Error with a plain-language reason when the connection fails or times out.
   */
  public async establishFinalConnection(
    printer: DiscoveredPrinter,
    modelId: PrinterModelId,
    options: FinalConnectionOptions
  ): Promise<PrinterBackend> {
    this.emit('final-connection-started', { printer, modelId });

    const known = modelId !== 'unknown' ? modelId : undefined;
    const family = known ? getModelSpec(known).family : undefined;
    // HTTP-only printers have no TCP server, so force-legacy can never work for them.
    let forceLegacy = options.forceLegacyMode;
    if (forceLegacy && family === 'http-only') {
      console.warn(`Ignoring forceLegacyMode for HTTP-only model ${modelId}: it has no TCP server`);
      forceLegacy = false;
    }
    const modern = family === 'dual-api' || family === 'http-only';

    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? FINAL_CONNECTION_TIMEOUT_MS;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onCallerAbort = (): void => controller.abort();
    if (options.signal?.aborted) {
      controller.abort();
    } else {
      options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    }
    this.pendingConnections.add(controller);

    try {
      const backend = await connectPrinter(
        {
          ipAddress: printer.ipAddress,
          serialNumber: printer.serialNumber || undefined,
          model: known,
          eventPort: printer.eventPort,
          commandPort: printer.commandPort,
        },
        {
          checkCode: modern && !forceLegacy ? options.checkCode : undefined,
          forceLegacy,
          signal: controller.signal,
        }
      );
      this.emit('final-connection-established', {
        ipAddress: printer.ipAddress,
        model: backend.model,
        family: backend.family,
      });
      return backend;
    } catch (error) {
      if (error instanceof ConnectAbortedError || controller.signal.aborted) {
        if (timedOut) {
          const seconds = Math.round(timeoutMs / 1000);
          const message = `The printer at ${printer.ipAddress} did not complete the connection in ${seconds} seconds. Make sure that the printer is on and that no other app uses it, then try again.`;
          this.emit('final-connection-failed', new Error(message));
          throw new Error(message);
        }
        this.emit('final-connection-cancelled', { ipAddress: printer.ipAddress });
        throw new ConnectionCancelledError();
      }
      this.emit('final-connection-failed', error);
      throw new Error(getConnectionErrorMessage(error));
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCallerAbort);
      this.pendingConnections.delete(controller);
    }
  }
}

export const getConnectionEstablishmentService = (): ConnectionEstablishmentService => {
  return ConnectionEstablishmentService.getInstance();
};
