/**
 * @fileoverview Tests for the app adapter around an ff-api printer backend.
 *
 * The feature set is the ff-api `PrinterCapabilities` plus the camera URLs; the per-printer
 * camera setting is an app setting, not a capability. The light follows ff-api
 * `capabilities.led` only: every modern printer (5M, 5M Pro, AD5X, Creator 5 series) drives
 * its light over HTTP, also a light the user fitted; legacy printers use TCP. No per-printer
 * setting changes this.
 */

import { describe, expect, it, jest } from '@jest/globals';
import {
  type FFMachineInfo,
  HttpPrinterBackend,
  MachineState,
  NotSupportedError,
  type PrinterBackend,
  type PrinterModelId,
  resolveCapabilities,
} from '@ghosttypes/ff-api';
import { PrinterBackendAdapter } from '../PrinterBackendAdapter.js';

const fakeBackend = (model: PrinterModelId) => {
  const setLed = jest.fn(async (_on: boolean) => true);
  const setFiltration = jest.fn(async () => {
    throw new NotSupportedError('setFiltration', model, 'Only the Adventurer 5M Pro has air filtration.');
  });
  const api = {
    model,
    capabilities: resolveCapabilities(model),
    setLed,
    setFiltration,
  } as unknown as PrinterBackend;
  return { api, setLed, setFiltration };
};

describe('PrinterBackendAdapter light control', () => {
  it.each([
    'adventurer-5m',
    'adventurer-5m-pro',
    'ad5x',
    'creator-5',
    'creator-5-pro',
  ] as const)('offers the light over HTTP on the %s', async (model) => {
    const { api, setLed } = fakeBackend(model);
    const adapter = new PrinterBackendAdapter(api);

    expect(adapter.isFeatureAvailable('led-control')).toBe(true);
    expect(adapter.getFeatures().capabilities.led).toMatchObject({ available: true, transport: 'http' });

    const result = await adapter.setLedEnabled(true);
    expect(result.success).toBe(true);
    expect(setLed).toHaveBeenCalledWith(true);
  });

  it('offers the light over TCP on a legacy printer without a setting', () => {
    const { api } = fakeBackend('generic-legacy');
    const adapter = new PrinterBackendAdapter(api);

    expect(adapter.isFeatureAvailable('led-control')).toBe(true);
    expect(adapter.getFeatures().capabilities.led.transport).toBe('tcp');
  });

  it('ignores an old customLedsEnabled setting', () => {
    const { api } = fakeBackend('adventurer-5m');
    const legacySettings = { customLedsEnabled: false } as Record<string, unknown>;
    const adapter = new PrinterBackendAdapter(api, legacySettings);

    expect(adapter.isFeatureAvailable('led-control')).toBe(true);
  });
});

describe('PrinterBackendAdapter features', () => {
  it('gates filtration on the 5M Pro only and chamber on the Creator 5 Pro only', () => {
    const pro = new PrinterBackendAdapter(fakeBackend('adventurer-5m-pro').api);
    const ad5x = new PrinterBackendAdapter(fakeBackend('ad5x').api);
    const c5 = new PrinterBackendAdapter(fakeBackend('creator-5').api);
    const c5pro = new PrinterBackendAdapter(fakeBackend('creator-5-pro').api);

    expect(pro.isFeatureAvailable('filtration')).toBe(true);
    expect(ad5x.isFeatureAvailable('filtration')).toBe(false);
    expect(c5pro.isFeatureAvailable('filtration')).toBe(false);
    expect(c5.getFeatures().capabilities.chamber.available).toBe(false);
    expect(c5pro.getFeatures().capabilities.chamber.available).toBe(true);
  });

  it('keeps the custom camera URL as an app setting and reports changes', () => {
    const adapter = new PrinterBackendAdapter(fakeBackend('ad5x').api);
    expect(adapter.isFeatureAvailable('camera')).toBe(false);

    const listener = jest.fn();
    adapter.on('feature-updated', listener);
    const changed = adapter.refreshPerPrinterSettings({
      customCameraEnabled: true,
      customCameraUrl: 'http://192.168.1.50:8080/stream',
    });

    expect(changed).toEqual(['customCameraEnabled', 'customCameraUrl']);
    expect(adapter.getFeatures().camera).toMatchObject({
      customEnabled: true,
      customUrl: 'http://192.168.1.50:8080/stream',
    });
    expect(adapter.isFeatureAvailable('camera')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('turns an ff-api NotSupportedError into a plain error result', async () => {
    const adapter = new PrinterBackendAdapter(fakeBackend('ad5x').api);
    const result = await adapter.setFiltration('internal');
    expect(result).toMatchObject({ success: false, error: 'Only the Adventurer 5M Pro has air filtration.' });
  });
});

/** An HTTP backend whose status read answers at once and whose camera probe waits for the test. */
const httpBackendWithSlowProbe = (model: PrinterModelId, cameraStreamUrl: string) => {
  let finishProbe: (url: string) => void = () => {};
  const detectCameraStream = jest.fn(
    () =>
      new Promise<string>((resolve) => {
        finishProbe = resolve;
      })
  );
  const info = {
    MachineState: MachineState.Ready,
    Status: 'ready',
    PrintFileName: '',
    ToolTemps: [],
    Extruder: { current: 25, set: 0 },
    PrintBed: { current: 25, set: 0 },
    NozzleSize: '0.4',
    CameraStreamUrl: cameraStreamUrl,
  } as unknown as FFMachineInfo;
  const api = Object.create(HttpPrinterBackend.prototype) as PrinterBackend;
  Object.assign(api, {
    model,
    capabilities: resolveCapabilities(model),
    getMachineInfo: jest.fn(async () => info),
    detectCameraStream,
  });
  return { api, detectCameraStream, finishProbe: (url: string) => finishProbe(url) };
};

describe('PrinterBackendAdapter camera probe', () => {
  it('finishes initialize without waiting for the fallback camera probe', async () => {
    const { api, detectCameraStream, finishProbe } = httpBackendWithSlowProbe('ad5x', '');
    const adapter = new PrinterBackendAdapter(api);
    const listener = jest.fn();
    adapter.on('feature-updated', listener);

    // The probe never settles until the test lets it, so a blocking probe hangs here.
    await adapter.initialize();
    expect(detectCameraStream).toHaveBeenCalledTimes(1);
    expect(adapter.isFeatureAvailable('camera')).toBe(false);

    // A second status read while the probe runs does not start another probe.
    await adapter.getStatus();
    expect(detectCameraStream).toHaveBeenCalledTimes(1);

    finishProbe('http://192.168.1.60:8080/?action=stream');
    await adapter.waitForCameraProbe();
    expect(adapter.getFeatures().camera.fallbackStreamUrl).toBe('http://192.168.1.60:8080/?action=stream');
    expect(adapter.isFeatureAvailable('camera')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does not probe when the printer reports its camera stream', async () => {
    const { api, detectCameraStream } = httpBackendWithSlowProbe('adventurer-5m-pro', 'http://192.168.1.61:8080/stream');
    const adapter = new PrinterBackendAdapter(api);

    await adapter.initialize();
    expect(detectCameraStream).not.toHaveBeenCalled();
    expect(adapter.getFeatures().camera.oemStreamUrl).toBe('http://192.168.1.61:8080/stream');
  });
});
