/**
 * @fileoverview Tests for ConnectionEstablishmentService.establishFinalConnection: the time
 * limit and cancellation abort ff-api `connectPrinter` through its `signal` option (so ff-api
 * closes the connections and the printer's TCP lock is released), and a cancel is reported as
 * `ConnectionCancelledError`, not as a failure.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { ConnectOptions, ConnectTarget, PrinterBackend } from '@ghosttypes/ff-api';

const connectPrinterMock = jest.fn<(target: ConnectTarget, options?: ConnectOptions) => Promise<PrinterBackend>>();

jest.mock('@ghosttypes/ff-api', () => {
  const actual = jest.requireActual<typeof import('@ghosttypes/ff-api')>('@ghosttypes/ff-api');
  return { ...actual, connectPrinter: connectPrinterMock };
});

import { ConnectAbortedError } from '@ghosttypes/ff-api';
import type { DiscoveredPrinter } from '@shared/types/printer.js';
import {
  ConnectionCancelledError,
  getConnectionEstablishmentService,
  isConnectionCancelled,
} from '../ConnectionEstablishmentService.js';

const printer: DiscoveredPrinter = {
  name: 'Shop',
  ipAddress: '192.168.1.50',
  serialNumber: 'SN50',
  model: undefined,
};

/** A connect that never finishes by itself; it rejects like ff-api when the signal aborts. */
const hangUntilAborted = (_target: ConnectTarget, options?: ConnectOptions) =>
  new Promise<PrinterBackend>((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new ConnectAbortedError()), {
      once: true,
    });
  });

describe('ConnectionEstablishmentService.establishFinalConnection', () => {
  const service = getConnectionEstablishmentService();

  beforeEach(() => {
    connectPrinterMock.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('passes an abort signal and no custom LED option to connectPrinter', async () => {
    const backend = { model: 'adventurer-5m', family: 'dual-api' } as unknown as PrinterBackend;
    connectPrinterMock.mockResolvedValue(backend);

    await expect(
      service.establishFinalConnection(printer, 'adventurer-5m', {
        checkCode: '123',
        forceLegacyMode: false,
      })
    ).resolves.toBe(backend);

    const options = connectPrinterMock.mock.calls[0][1];
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.signal?.aborted).toBe(false);
    expect(options).not.toHaveProperty('customLedControl');
  });

  it('aborts the connect when the time limit expires and reports a timeout', async () => {
    connectPrinterMock.mockImplementation(hangUntilAborted);

    const attempt = service.establishFinalConnection(printer, 'adventurer-5m', {
      checkCode: '123',
      forceLegacyMode: false,
      timeoutMs: 20,
    });

    await expect(attempt).rejects.toThrow('did not complete the connection');
    await expect(attempt).rejects.not.toBeInstanceOf(ConnectionCancelledError);
    expect(connectPrinterMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('reports a cancel through the caller signal as ConnectionCancelledError', async () => {
    connectPrinterMock.mockImplementation(hangUntilAborted);
    const controller = new AbortController();

    const attempt = service.establishFinalConnection(printer, 'ad5x', {
      checkCode: '123',
      forceLegacyMode: false,
      signal: controller.signal,
    });
    controller.abort();

    await expect(attempt).rejects.toBeInstanceOf(ConnectionCancelledError);
    expect(connectPrinterMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it('cancels every pending attempt with cancelPendingConnections()', async () => {
    connectPrinterMock.mockImplementation(hangUntilAborted);

    const first = service.establishFinalConnection(printer, 'adventurer-5m', {
      checkCode: '123',
      forceLegacyMode: false,
    });
    const second = service.establishFinalConnection({ ...printer, ipAddress: '192.168.1.51' }, 'adventurer-5m-pro', {
      checkCode: '123',
      forceLegacyMode: false,
    });

    expect(service.cancelPendingConnections()).toBe(2);
    await expect(first).rejects.toBeInstanceOf(ConnectionCancelledError);
    await expect(second).rejects.toBeInstanceOf(ConnectionCancelledError);
    expect(service.cancelPendingConnections()).toBe(0);
  });

  it('keeps a normal connection error as an error', async () => {
    connectPrinterMock.mockRejectedValue(new Error('Wrong check code'));

    const attempt = service.establishFinalConnection(printer, 'adventurer-5m', {
      checkCode: 'bad',
      forceLegacyMode: false,
    });

    await expect(attempt).rejects.toThrow();
    await attempt.catch((error: unknown) => {
      expect(isConnectionCancelled(error)).toBe(false);
    });
  });

  it('treats the ff-api ConnectAbortedError as a cancel', () => {
    expect(isConnectionCancelled(new ConnectAbortedError())).toBe(true);
    expect(isConnectionCancelled(new ConnectionCancelledError())).toBe(true);
    expect(isConnectionCancelled(new Error('x'))).toBe(false);
  });
});
