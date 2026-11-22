/**
 * @fileoverview Printer control IPC handlers for temperature, LED, print control, and operational commands.
 *
 * Provides IPC handlers for direct printer control operations on the active printer context:
 * - Temperature control (bed/extruder, per-tool and chamber set/cancel)
 * - LED control (on/off)
 * - Print job control (pause/resume/cancel)
 * - Axis homing
 * - Filtration control (off/internal/external)
 * - Platform clearing after a print
 *
 * Key exports:
 * - registerControlHandlers(): Registers all printer control IPC handlers
 *
 * Every operation goes through the context's `PrinterBackendAdapter`, which calls the ff-api
 * family backend. ff-api picks the transport (HTTP or TCP) per model and throws
 * `NotSupportedError` for an operation the printer cannot do; the adapter turns that into a
 * plain error message. The handlers never pick a client or inspect the model.
 */

import type { FiltrationMode } from '@ghosttypes/ff-api';
import type { CommandResult } from '@shared/types/printer-backend/index.js';
import { ipcMain } from 'electron';
import type { PrinterBackendAdapter } from '../../managers/PrinterBackendAdapter.js';
import type { PrinterBackendManager } from '../../managers/PrinterBackendManager.js';
import { getPrinterContextManager } from '../../managers/PrinterContextManager.js';

/** The IPC reply shape the renderer reads. */
interface ControlReply {
  readonly success: boolean;
  readonly data?: boolean;
  readonly error?: string;
}

/**
 * Register all printer control related IPC handlers
 */
export function registerControlHandlers(backendManager: PrinterBackendManager): void {
  /** Runs one adapter command on the active context and logs the result. */
  const withBackend = async (
    label: string,
    action: (backend: PrinterBackendAdapter) => Promise<CommandResult>
  ): Promise<ControlReply> => {
    try {
      const contextId = getPrinterContextManager().getActiveContextId();
      if (!contextId) {
        return { success: false, error: 'No active printer context' };
      }
      if (!backendManager.isBackendReady(contextId)) {
        return { success: false, error: 'Printer not connected' };
      }
      const backend = backendManager.getBackendForContext(contextId);
      if (!backend) {
        return { success: false, error: 'Backend not available' };
      }
      const result = await action(backend);
      console.log(label, result.success ? 'ok' : result.error);
      return result.success ? { success: true, data: true } : { success: false, error: result.error };
    } catch (error) {
      console.error(`Error: ${label}:`, error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  };

  // Temperature control
  ipcMain.handle('set-bed-temp', async (_event, temperature: number) =>
    withBackend(`Set bed temperature to ${temperature}°C`, (backend) => backend.setBedTemperature(temperature))
  );

  ipcMain.handle('set-extruder-temp', async (_event, temperature: number) =>
    withBackend(`Set extruder temperature to ${temperature}°C`, (backend) =>
      backend.setExtruderTemperature(temperature)
    )
  );

  ipcMain.handle('turn-off-bed-temp', async () =>
    withBackend('Turn off bed temperature', (backend) => backend.cancelBedTemperature())
  );

  ipcMain.handle('turn-off-extruder-temp', async () =>
    withBackend('Turn off extruder temperature', (backend) => backend.cancelExtruderTemperature())
  );

  // Per-tool and chamber temperature (Creator 5 series; chamber on the Creator 5 Pro only).
  ipcMain.handle('set-tool-temp', async (_event, toolIndex: number, temperature: number) =>
    withBackend(`Set tool ${toolIndex} temperature to ${temperature}°C`, (backend) =>
      backend.setToolTemperature(toolIndex, temperature)
    )
  );

  ipcMain.handle('turn-off-tool-temp', async (_event, toolIndex: number) =>
    withBackend(`Turn off tool ${toolIndex} temperature`, (backend) => backend.cancelToolTemperature(toolIndex))
  );

  ipcMain.handle('set-chamber-temp', async (_event, temperature: number) =>
    withBackend(`Set chamber temperature to ${temperature}°C`, (backend) => backend.setChamberTemperature(temperature))
  );

  ipcMain.handle('turn-off-chamber-temp', async () =>
    withBackend('Turn off chamber temperature', (backend) => backend.cancelChamberTemperature())
  );

  // Clear the build plate status after a print (modern printers only)
  ipcMain.handle('clear-status', async () =>
    withBackend('Clear platform status', (backend) => backend.clearPlatform())
  );

  // LED control: ff-api drives the light from the model (HTTP or TCP)
  ipcMain.handle('led-on', async () => withBackend('Turn on LED', (backend) => backend.setLedEnabled(true)));

  ipcMain.handle('led-off', async () => withBackend('Turn off LED', (backend) => backend.setLedEnabled(false)));

  // Print control
  ipcMain.handle('pause-print', async () => withBackend('Pause print job', (backend) => backend.pauseJob()));

  ipcMain.handle('resume-print', async () => withBackend('Resume print job', (backend) => backend.resumeJob()));

  ipcMain.handle('cancel-print', async () => withBackend('Cancel print job', (backend) => backend.cancelJob()));

  // Home axes (needs the TCP command channel)
  ipcMain.handle('home-axes', async () => withBackend('Home all axes', (backend) => backend.homeAxes()));

  // Filtration control (Adventurer 5M Pro only)
  ipcMain.handle('set-filtration', async (_event, mode: FiltrationMode) => {
    if (mode !== 'off' && mode !== 'internal' && mode !== 'external') {
      return { success: false, error: 'Invalid filtration mode' };
    }
    return withBackend(`Set filtration ${mode}`, (backend) => backend.setFiltration(mode));
  });
}
