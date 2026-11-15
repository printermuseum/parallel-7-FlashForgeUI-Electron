/**
 * @fileoverview Tests for Creator 5 / Creator 5 Pro capability flags: chamber control
 * is offered on the Creator 5 Pro only, and neither model offers filtration control.
 */

jest.mock('@ghosttypes/ff-api', () => {
  class FiveMClient {}
  class FlashForgeClient {}
  return { FiveMClient, FlashForgeClient };
});

import { FiveMClient } from '@ghosttypes/ff-api';
import type { BackendInitOptions } from '@shared/types/printer-backend/index.js';
import { Creator5Backend } from '../Creator5Backend.js';

function createBackend(printerModel: 'creator-5' | 'creator-5-pro'): Creator5Backend {
  const options = {
    printerModel,
    primaryClient: new FiveMClient(),
    printerDetails: {
      name: 'Test Creator 5',
      ipAddress: '127.0.0.1',
      serialNumber: 'SN-1',
      typeName: 'Creator 5',
    },
  } as unknown as BackendInitOptions;
  return new Creator5Backend(options);
}

function statusFields(backend: Creator5Backend): Record<string, unknown> {
  return (
    backend as unknown as { getAdditionalStatusFields(info: unknown): Record<string, unknown> }
  ).getAdditionalStatusFields(null);
}

function filtration(backend: Creator5Backend): { available: boolean; controllable: boolean } {
  return (
    backend as unknown as {
      getBaseFeatures(): { filtration: { available: boolean; controllable: boolean } };
    }
  ).getBaseFeatures().filtration;
}

describe('Creator5Backend capabilities', () => {
  it('offers chamber control on the Creator 5 Pro', () => {
    expect(statusFields(createBackend('creator-5-pro')).hasChamberControl).toBe(true);
  });

  it('does not offer chamber control on the plain Creator 5', () => {
    expect(statusFields(createBackend('creator-5')).hasChamberControl).toBe(false);
  });

  it.each([
    'creator-5',
    'creator-5-pro',
  ] as const)('offers no filtration control on %s (the printer ignores the command)', (model) => {
    expect(filtration(createBackend(model)).controllable).toBe(false);
  });
});
