/**
 * @fileoverview Tests for ConnectionEstablishmentService.identifyPrinter (issue #17).
 * When the discovery USB product ID identifies a model, identification must not open a
 * TCP probe (the Creator 5 series has no TCP server). A printer with no product ID still
 * gets one M115 probe, which also reports the serial number.
 */

import { afterEach, describe, expect, it, jest } from '@jest/globals';
import type { DiscoveredPrinter } from '@shared/types/printer.js';
import { getConnectionEstablishmentService } from '../ConnectionEstablishmentService.js';

type ProbeResult = { typeName: string; name: string; serialNumber: string } | null;
type ProbeSpyTarget = {
  probeM115: (printer: DiscoveredPrinter, timeout: number) => Promise<ProbeResult>;
};

describe('ConnectionEstablishmentService.identifyPrinter', () => {
  const service = getConnectionEstablishmentService();
  const probeTarget = service as unknown as ProbeSpyTarget;

  const basePrinter: DiscoveredPrinter = {
    name: 'Printer at 192.168.1.184',
    ipAddress: '192.168.1.184',
    serialNumber: 'SNCRE5PRO001',
    model: undefined,
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    [35, 'adventurer-5m', 'Adventurer 5M'],
    [36, 'adventurer-5m-pro', 'Adventurer 5M Pro'],
    [38, 'ad5x', 'AD5X'],
    [40, 'creator-5', 'Creator 5'],
    [41, 'creator-5-pro', 'Creator 5 Pro'],
  ] as const)('types product ID %i as %s without a TCP probe', async (productId, modelId, typeName) => {
    const probe = jest.spyOn(probeTarget, 'probeM115');
    const result = await service.identifyPrinter({ ...basePrinter, productId });
    expect(probe).not.toHaveBeenCalled();
    expect(result).toMatchObject({ success: true, modelId, typeName });
  });

  it('uses the model resolved by ff-api discovery when there is no product ID', async () => {
    const probe = jest.spyOn(probeTarget, 'probeM115');
    const result = await service.identifyPrinter({ ...basePrinter, modelId: 'creator-5-pro' });
    expect(probe).not.toHaveBeenCalled();
    expect(result.modelId).toBe('creator-5-pro');
  });

  it('probes M115 for a dual-API printer with no serial number', async () => {
    const probe = jest.spyOn(probeTarget, 'probeM115').mockResolvedValue({
      typeName: 'Flashforge Adventurer 5M Pro',
      name: 'Shop',
      serialNumber: 'SN9',
    });
    const result = await service.identifyPrinter({
      ...basePrinter,
      serialNumber: '',
      productId: 36,
    });
    expect(probe).toHaveBeenCalled();
    expect(result).toMatchObject({
      success: true,
      modelId: 'adventurer-5m-pro',
      serialNumber: 'SN9',
    });
  });

  it('resolves the model from the M115 type when there is no product ID', async () => {
    jest
      .spyOn(probeTarget, 'probeM115')
      .mockResolvedValueOnce({
        typeName: 'Flashforge Adventurer 5M',
        name: 'A',
        serialNumber: 'S1',
      })
      .mockResolvedValueOnce({ typeName: 'Flashforge Adventurer 4', name: 'B', serialNumber: 'S2' })
      .mockResolvedValueOnce({ typeName: 'FlashForge Finder', name: 'C', serialNumber: 'S3' });
    expect((await service.identifyPrinter(basePrinter)).modelId).toBe('adventurer-5m');
    expect((await service.identifyPrinter(basePrinter)).modelId).toBe('adventurer-4');
    expect((await service.identifyPrinter(basePrinter)).modelId).toBe('generic-legacy');
  });

  it('leaves the model to the ff-api legacy connect when the probe gets no readable answer', async () => {
    jest.spyOn(probeTarget, 'probeM115').mockResolvedValue(null);
    const result = await service.identifyPrinter(basePrinter);
    expect(result).toMatchObject({ success: true, modelId: 'unknown' });
  });
});
