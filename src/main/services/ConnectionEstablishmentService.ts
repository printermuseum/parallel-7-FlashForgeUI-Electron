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
 *
 * Key exports:
 * - ConnectionEstablishmentService class
 * - getConnectionEstablishmentService(): Singleton accessor
 */

import {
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

/** Settings that shape the final connection. */
export interface FinalConnectionOptions {
  readonly checkCode: string;
  readonly forceLegacyMode: boolean;
}

/**
 * Service responsible for identifying printers and establishing connections
 */
export class ConnectionEstablishmentService extends EventEmitter {
  private static instance: ConnectionEstablishmentService | null = null;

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
   * Establish the final connection through ff-api.
   * @param modelId Model from identification; `unknown` lets ff-api resolve it.
   * @throws Error with a plain-language reason when the connection fails.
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
        }
      );
      this.emit('final-connection-established', {
        ipAddress: printer.ipAddress,
        model: backend.model,
        family: backend.family,
      });
      return backend;
    } catch (error) {
      this.emit('final-connection-failed', error);
      throw new Error(getConnectionErrorMessage(error));
    }
  }
}

export const getConnectionEstablishmentService = (): ConnectionEstablishmentService => {
  return ConnectionEstablishmentService.getInstance();
};
