/**
 * @fileoverview Tests for PrinterDiscoveryService discovery orchestration,
 * singleton lifecycle, and ff-api adapter behavior.
 */

const discoverMock = jest.fn();

jest.mock('@ghosttypes/ff-api', () => ({
  getModelSpec: jest.requireActual('@ghosttypes/ff-api').getModelSpec,
  PrinterDiscovery: jest.fn().mockImplementation(() => ({
    discover: discoverMock,
  })),
}));

import { PrinterDiscoveryService } from '../PrinterDiscoveryService.js';

describe('PrinterDiscoveryService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (PrinterDiscoveryService as any).instance = null;
  });

  afterEach(() => {
    (PrinterDiscoveryService as any).instance = null;
  });

  it('maps discovered printers including command/event ports', async () => {
    discoverMock.mockResolvedValue([
      {
        name: 'Emulator One',
        ipAddress: '127.0.0.1',
        serialNumber: 'SN-1',
        commandPort: 19099,
        eventPort: 19098,
        model: 'ad5x',
      },
    ]);

    const service = PrinterDiscoveryService.getInstance();
    const printers = await service.scanNetwork(2000, 500, 1);

    expect(printers).toEqual([
      {
        name: 'Emulator One',
        ipAddress: '127.0.0.1',
        serialNumber: 'SN-1',
        commandPort: 19099,
        eventPort: 19098,
        modelId: 'ad5x',
        model: 'AD5X',
        status: 'Discovered',
      },
    ]);
  });

  it('returns a single IP match with command/event ports', async () => {
    discoverMock.mockResolvedValue([
      {
        name: 'Emulator One',
        ipAddress: '127.0.0.1',
        serialNumber: 'SN-1',
        commandPort: 19099,
        eventPort: 19098,
        model: 'ad5x',
      },
      {
        name: 'Emulator Two',
        ipAddress: '127.0.0.2',
        serialNumber: 'SN-2',
        commandPort: 19199,
        eventPort: 19198,
        model: 'unknown',
      },
    ]);

    const service = PrinterDiscoveryService.getInstance();
    const printer = await service.scanSingleIP('127.0.0.2');

    expect(printer).toEqual({
      name: 'Emulator Two',
      ipAddress: '127.0.0.2',
      serialNumber: 'SN-2',
      commandPort: 19199,
      eventPort: 19198,
      modelId: 'unknown',
      model: 'Unknown',
      status: 'Discovered',
    });
  });
});
