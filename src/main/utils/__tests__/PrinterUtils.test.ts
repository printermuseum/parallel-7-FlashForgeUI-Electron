/**
 * @fileoverview Unit tests for the printer helpers built on the ff-api model registry.
 * The PID table and the model families live in ff-api; these tests cover the app helpers
 * (saved-model migration, family checks, display names).
 */
import { describe, expect, it } from '@jest/globals';
import {
  detectPrinterModelType,
  getControlFlagsForModel,
  getModelDisplayName,
  isHttpOnlyModel,
  isModernModel,
  supportsDualAPI,
} from '../PrinterUtils.js';

describe('detectPrinterModelType (saved model name migration)', () => {
  it('detects modern models from the model name', () => {
    expect(detectPrinterModelType('FlashForge Adventurer 5M Pro')).toBe('adventurer-5m-pro');
    expect(detectPrinterModelType('Adventurer 5M')).toBe('adventurer-5m');
    expect(detectPrinterModelType('AD5X')).toBe('ad5x');
    expect(detectPrinterModelType('Creator 5 Pro')).toBe('creator-5-pro');
    expect(detectPrinterModelType('Creator 5')).toBe('creator-5');
  });

  it('detects the Adventurer 3 and 4 and falls back to generic-legacy', () => {
    expect(detectPrinterModelType('Adventurer 4')).toBe('adventurer-4');
    expect(detectPrinterModelType('Adventurer 3')).toBe('adventurer-3');
    expect(detectPrinterModelType('FlashForge Finder')).toBe('generic-legacy');
    expect(detectPrinterModelType('')).toBe('generic-legacy');
  });
});

describe('model families (from the ff-api registry)', () => {
  it('marks only the Creator 5 series as HTTP-only', () => {
    expect(isHttpOnlyModel('creator-5')).toBe(true);
    expect(isHttpOnlyModel('creator-5-pro')).toBe(true);
    for (const model of ['adventurer-5m', 'adventurer-5m-pro', 'ad5x', 'adventurer-4', 'generic-legacy'] as const) {
      expect(isHttpOnlyModel(model)).toBe(false);
    }
  });

  it('marks 5M, 5M Pro and AD5X as dual-API', () => {
    expect(supportsDualAPI('adventurer-5m')).toBe(true);
    expect(supportsDualAPI('adventurer-5m-pro')).toBe(true);
    expect(supportsDualAPI('ad5x')).toBe(true);
    expect(supportsDualAPI('creator-5')).toBe(false);
    expect(supportsDualAPI('adventurer-3')).toBe(false);
  });

  it('treats the Creator 5 series as modern (check code required)', () => {
    expect(isModernModel('creator-5')).toBe(true);
    expect(isModernModel('ad5x')).toBe(true);
    expect(isModernModel('adventurer-4')).toBe(false);
    expect(isModernModel('unknown')).toBe(false);
    expect(isModernModel(undefined)).toBe(false);
  });
});

describe('getModelDisplayName', () => {
  it('uses the registry display names', () => {
    expect(getModelDisplayName('creator-5-pro')).toBe('Creator 5 Pro');
    expect(getModelDisplayName('adventurer-4')).toBe('Adventurer 4');
    expect(getModelDisplayName('generic-legacy')).toBe('Legacy Printer');
  });
});

describe('getControlFlagsForModel (UI controls from the ff-api capabilities)', () => {
  it('gives the dual-API printers reboot, G-code and stored-job start', () => {
    expect(getControlFlagsForModel('adventurer-5m')).toEqual({
      reboot: true,
      toolChanger: false,
      gcode: true,
      localJobList: true,
      storedJobStart: true,
    });
    expect(getControlFlagsForModel('adventurer-5m-pro')?.reboot).toBe(true);
  });

  it('starts AD5X stored jobs from the recent list only', () => {
    expect(getControlFlagsForModel('ad5x')).toEqual({
      reboot: true,
      toolChanger: false,
      gcode: true,
      localJobList: false,
      storedJobStart: true,
    });
  });

  it('gives the Creator 5 series the tool-changer layout and no G-code or stored-job start', () => {
    for (const model of ['creator-5', 'creator-5-pro'] as const) {
      expect(getControlFlagsForModel(model)).toEqual({
        reboot: false,
        toolChanger: true,
        gcode: false,
        localJobList: false,
        storedJobStart: false,
      });
    }
  });

  it('gives legacy printers G-code and the local list but no reboot', () => {
    for (const model of ['adventurer-4', 'adventurer-3', 'generic-legacy'] as const) {
      expect(getControlFlagsForModel(model)).toEqual({
        reboot: false,
        toolChanger: false,
        gcode: true,
        localJobList: true,
        storedJobStart: true,
      });
    }
  });

  it('returns undefined before the model is known', () => {
    expect(getControlFlagsForModel(undefined)).toBeUndefined();
  });
});
