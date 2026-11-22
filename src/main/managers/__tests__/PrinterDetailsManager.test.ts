/**
 * @fileoverview Tests for PrinterDetailsManager loading saved printers written by older
 * versions. The removed `customLedsEnabled` setting must not stop the file from loading; the
 * key is dropped (whatever its value) and the file is saved again without it.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

let userDataDir = '';

jest.mock('electron', () => ({
  app: { getPath: () => userDataDir },
}));

import { PrinterDetailsManager } from '../PrinterDetailsManager.js';

describe('PrinterDetailsManager with an old settings file', () => {
  beforeEach(() => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffui-details-'));
  });

  afterEach(() => {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  it.each([true, false, 'yes'])('loads a saved printer with customLedsEnabled=%p and drops the key', async (value) => {
    const filePath = path.join(userDataDir, 'printer_details.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        lastUsedPrinterSerial: 'SN1',
        printers: {
          SN1: {
            Name: 'Shop',
            IPAddress: '192.168.1.10',
            SerialNumber: 'SN1',
            CheckCode: '123',
            ClientType: 'new',
            printerModel: 'Adventurer 5M',
            modelType: 'adventurer-5m',
            customCameraEnabled: false,
            customCameraUrl: '',
            customLedsEnabled: value,
            forceLegacyMode: false,
            lastConnected: '2026-01-01T00:00:00.000Z',
          },
        },
      })
    );

    const manager = new PrinterDetailsManager();
    const saved = manager.getSavedPrinter('SN1');

    expect(saved).not.toBeNull();
    expect(saved?.Name).toBe('Shop');
    expect(saved).not.toHaveProperty('customLedsEnabled');

    // The cleaned file is written back in the background.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const rewritten = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(rewritten.printers.SN1).not.toHaveProperty('customLedsEnabled');
  });
});
