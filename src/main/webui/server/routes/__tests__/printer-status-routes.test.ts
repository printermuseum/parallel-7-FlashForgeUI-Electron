/**
 * @fileoverview Tests for printer-status WebUI routes covering normalized status
 * payloads, command responses, and backend-availability guard rails.
 */

import { resolveCapabilities } from '@ghosttypes/ff-api';
import express from 'express';
import { registerPrinterStatusRoutes } from '../printer-status-routes.js';
import { startTestServer } from '../test-server.js';

describe('printer-status-routes', () => {
  function createDependencies(overrides: Record<string, unknown> = {}) {
    return {
      backendManager: {
        isBackendReady: jest.fn().mockReturnValue(true),
        getPrinterStatus: jest.fn().mockResolvedValue({
          success: true,
          // ff-api PrinterSnapshot (only the fields the route reads)
          snapshot: {
            state: 'Printing',
            temperatures: {
              bed: { current: 60, target: 65, isHeating: true },
              extruder: { current: 220, target: 225, isHeating: true },
              chamber: null,
            },
            toolTemps: [{ current: 220, target: 225, isHeating: true }],
            filtration: { available: true, mode: 'internal', tvocLevel: 0 },
            job: {
              fileName: 'demo.gcode',
              isActive: true,
              thumbnailUrl: '',
              progress: {
                percentage: 42,
                currentLayer: 12,
                totalLayers: 40,
                timeRemainingMinutes: 120,
                elapsedSeconds: 600,
                weightUsed: 18.5,
                lengthUsed: 1.25,
                formattedEta: '04:48',
                completionTime: null,
              },
            },
            cumulative: { totalPrintTimeMinutes: 654, totalFilamentMeters: 321 },
          },
        }),
        getFeatures: jest.fn().mockReturnValue({
          capabilities: resolveCapabilities('adventurer-5m-pro'),
          camera: { oemStreamUrl: '', fallbackStreamUrl: '', customUrl: null, customEnabled: false },
        }),
        getBackendForContext: jest.fn().mockReturnValue({ modelType: 'adventurer-5m-pro' }),
        isFeatureAvailable: jest.fn().mockImplementation((_contextId: string, feature: string) => {
          return feature === 'camera' || feature === 'led-control' || feature === 'filtration';
        }),
        configureMaterialSlot: jest.fn().mockResolvedValue({ success: true }),
        getMaterialStationStatus: jest.fn().mockReturnValue({
          connected: true,
          slots: [],
          activeSlot: null,
          overallStatus: 'ready',
          errorMessage: null,
        }),
      },
      contextManager: {
        getActiveContextId: jest.fn().mockReturnValue('context-1'),
        getContext: jest.fn().mockReturnValue({
          id: 'context-1',
          printerDetails: {
            IPAddress: '192.168.1.10',
          },
        }),
      },
      connectionManager: {},
      configManager: {},
      spoolmanService: {},
      ...overrides,
    } as any;
  }

  it('maps printer status responses into the WebUI payload shape', async () => {
    const server = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, createDependencies());
      app.use('/api', router);
    });

    const response = await fetch(`${server.baseUrl}/api/printer/status?contextId=context-1`);
    const body = await response.json();

    await server.close();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      status: {
        printerState: 'Printing',
        bedTemperature: 60,
        bedTargetTemperature: 65,
        nozzleTemperature: 220,
        nozzleTargetTemperature: 225,
        progress: 42,
        currentLayer: 12,
        totalLayers: 40,
        jobName: 'demo.gcode',
        timeElapsed: 10,
        timeRemaining: 120,
        filtrationMode: 'internal',
        estimatedWeight: 18.5,
        estimatedLength: 1.25,
        cumulativeFilament: 321,
        cumulativePrintTime: 654,
        formattedEta: '04:48',
        completionTime: null,
        elapsedTimeSeconds: 600,
        isCreator5Pro: false,
        tvocLevel: 0,
      },
    });
  });

  it('reports printer features using backend availability checks', async () => {
    const deps = createDependencies();
    const server = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, deps);
      app.use('/api', router);
    });

    const response = await fetch(`${server.baseUrl}/api/printer/features?contextId=context-1`);
    const body = await response.json();

    await server.close();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      features: {
        hasCamera: true,
        hasLED: true,
        hasFiltration: true,
        hasMaterialStation: false,
        canPause: true,
        canResume: true,
        canCancel: true,
        ledUsesLegacyAPI: false,
        hasMultiTool: false,
        isCreator5Pro: false,
        gcodeCommands: { available: true },
      },
    });
  });

  it('returns material-station data only when the printer supports it', async () => {
    const unsupportedDeps = createDependencies({
      backendManager: {
        ...createDependencies().backendManager,
        isFeatureAvailable: jest.fn().mockReturnValue(false),
      },
    });
    const unsupportedServer = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, unsupportedDeps);
      app.use('/api', router);
    });

    const unsupportedResponse = await fetch(
      `${unsupportedServer.baseUrl}/api/printer/material-station?contextId=context-1`
    );
    const unsupportedBody = await unsupportedResponse.json();
    await unsupportedServer.close();

    expect(unsupportedResponse.status).toBe(200);
    expect(unsupportedBody).toEqual({
      success: false,
      error: 'Material station not available on this printer',
    });

    const supportedDeps = createDependencies({
      backendManager: {
        ...createDependencies().backendManager,
        isFeatureAvailable: jest
          .fn()
          .mockImplementation((_contextId: string, feature: string) => feature === 'material-station'),
      },
    });
    const supportedServer = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, supportedDeps);
      app.use('/api', router);
    });

    const supportedResponse = await fetch(
      `${supportedServer.baseUrl}/api/printer/material-station?contextId=context-1`
    );
    const supportedBody = await supportedResponse.json();
    await supportedServer.close();

    expect(supportedResponse.status).toBe(200);
    expect(supportedBody).toEqual({
      success: true,
      status: {
        connected: true,
        slots: [],
        activeSlot: null,
        overallStatus: 'ready',
        errorMessage: null,
      },
    });
  });

  it('configures a material-station slot via the backend manager', async () => {
    const deps = createDependencies({
      backendManager: {
        ...createDependencies().backendManager,
        isFeatureAvailable: jest
          .fn()
          .mockImplementation((_contextId: string, feature: string) => feature === 'material-station'),
      },
    });
    const server = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, deps);
      app.use('/api', router);
    });

    const response = await fetch(`${server.baseUrl}/api/printer/material-station/slot?contextId=context-1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 2, materialName: 'PLA', colorHex: '#F72224' }),
    });
    const body = await response.json();
    await server.close();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(deps.backendManager.configureMaterialSlot).toHaveBeenCalledWith('context-1', 2, 'PLA', '#F72224');
  });

  it('rejects a material-station slot write with an invalid color', async () => {
    const deps = createDependencies({
      backendManager: {
        ...createDependencies().backendManager,
        isFeatureAvailable: jest
          .fn()
          .mockImplementation((_contextId: string, feature: string) => feature === 'material-station'),
      },
    });
    const server = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, deps);
      app.use('/api', router);
    });

    const response = await fetch(`${server.baseUrl}/api/printer/material-station/slot?contextId=context-1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 2, materialName: 'PLA', colorHex: 'nothex' }),
    });
    await server.close();

    expect(response.status).toBe(400);
    expect(deps.backendManager.configureMaterialSlot).not.toHaveBeenCalled();
  });

  it('rejects a material-station slot write with a non-6-digit hex color', async () => {
    const deps = createDependencies({
      backendManager: {
        ...createDependencies().backendManager,
        isFeatureAvailable: jest
          .fn()
          .mockImplementation((_contextId: string, feature: string) => feature === 'material-station'),
      },
    });
    const server = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, deps);
      app.use('/api', router);
    });

    const response = await fetch(`${server.baseUrl}/api/printer/material-station/slot?contextId=context-1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 2, materialName: 'PLA', colorHex: '#FFF' }),
    });
    await server.close();

    expect(response.status).toBe(400);
    expect(deps.backendManager.configureMaterialSlot).not.toHaveBeenCalled();
  });

  it('rejects a material-station slot write with a missing material name', async () => {
    const deps = createDependencies({
      backendManager: {
        ...createDependencies().backendManager,
        isFeatureAvailable: jest
          .fn()
          .mockImplementation((_contextId: string, feature: string) => feature === 'material-station'),
      },
    });
    const server = await startTestServer((app) => {
      const router = express.Router();
      registerPrinterStatusRoutes(router, deps);
      app.use('/api', router);
    });

    const response = await fetch(`${server.baseUrl}/api/printer/material-station/slot?contextId=context-1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slot: 2, materialName: null, colorHex: '#F72224' }),
    });
    await server.close();

    expect(response.status).toBe(400);
    expect(deps.backendManager.configureMaterialSlot).not.toHaveBeenCalled();
  });
});
