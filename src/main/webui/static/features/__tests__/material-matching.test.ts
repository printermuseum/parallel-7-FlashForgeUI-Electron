/**
 * @jest-environment jsdom
 */

/**
 * @fileoverview Jest coverage for slot sharing in the WebUI material matching dialog.
 *
 * A pre-sliced file can need black, white, black, white from a station that holds
 * one black and one white spool. The dialog must let several tools map to the same
 * slot, show which tools use a slot, keep the material check, and send every
 * mapping. A tool that joins a slot takes over the spool choice of that slot.
 * On an AD5X (one nozzle) a shared slot shows a notice that never blocks Confirm.
 */

const mockSendJobStartRequest = jest.fn();
let mockMatchingState: any = null;
const mockState: any = { authRequired: false, authToken: null, pendingJobStart: null, spoolmanConfig: null };

jest.mock('../../core/AppState.js', () => ({
  getMaterialMatchingState: () => mockMatchingState,
  setMaterialMatchingState: (value: unknown) => {
    mockMatchingState = value;
  },
  state: mockState,
}));

jest.mock('../../core/Transport.js', () => ({
  apiRequest: jest.fn(),
}));

jest.mock('../job-control.js', () => ({
  sendJobStartRequest: (...args: unknown[]) => mockSendJobStartRequest(...args),
}));

import {
  confirmMaterialMatching,
  renderMaterialMappings,
  renderMaterialRequirements,
  renderMaterialSlots,
  setupMaterialMatchingHandlers,
} from '../material-matching.js';

const BLACK = '#111111';
const WHITE = '#FFFFFF';

/** Four tools: black, white, black, white. */
const JOB = {
  fileName: 'four-color.3mf',
  displayName: 'four-color.3mf',
  metadataType: 'ad5x' as const,
  toolDatas: [
    { toolId: 0, materialName: 'PLA', materialColor: BLACK, filamentWeight: 5, slotId: 0 },
    { toolId: 1, materialName: 'PLA', materialColor: WHITE, filamentWeight: 5, slotId: 0 },
    { toolId: 2, materialName: 'PLA', materialColor: BLACK, filamentWeight: 5, slotId: 0 },
    { toolId: 3, materialName: 'PLA', materialColor: WHITE, filamentWeight: 5, slotId: 0 },
  ],
};

/** Slot 1 black PLA, slot 2 white PLA, slot 3 PETG, slot 4 empty. */
const STATION = {
  connected: true,
  activeSlot: null,
  errorMessage: null,
  slots: [
    { slotId: 1, isEmpty: false, materialType: 'PLA', materialColor: BLACK },
    { slotId: 2, isEmpty: false, materialType: 'PLA', materialColor: WHITE },
    { slotId: 3, isEmpty: false, materialType: 'PETG', materialColor: '#FF0000' },
    { slotId: 4, isEmpty: true, materialType: null, materialColor: null },
  ],
};

function buildDom(): void {
  document.body.innerHTML = `
    <div id="material-matching-error" class="hidden"></div>
    <div id="material-matching-warning" class="hidden"><div id="material-matching-warning-list"></div></div>
    <div id="material-matching-shared-slot" class="hidden"><div id="material-matching-shared-slot-list"></div></div>
    <div id="material-job-requirements"></div>
    <div id="material-slot-list"></div>
    <div id="material-mappings"></div>
    <button id="material-matching-confirm" disabled>Confirm</button>
  `;
}

function openDialog(spools: unknown[] | null = null): void {
  mockMatchingState = {
    pending: { filename: JOB.fileName, leveling: false, startNow: true, job: JOB },
    materialStation: STATION,
    selectedToolId: null,
    mappings: new Map(),
    spoolChoices: new Map(),
    spools,
  };
  renderMaterialRequirements(JOB as any);
  renderMaterialSlots(STATION as any);
  renderMaterialMappings();
}

function clickTool(toolId: number): void {
  document.querySelector<HTMLElement>(`.material-tool-item[data-tool-id="${toolId}"]`)?.click();
}

function slotElement(slotId: number): HTMLElement {
  const element = document.querySelector<HTMLElement>(`.material-slot-item[data-slot-id="${slotId}"]`);
  if (!element) {
    throw new Error(`slot ${slotId} not rendered`);
  }
  return element;
}

function mapTool(toolId: number, slotId: number): void {
  clickTool(toolId);
  slotElement(slotId).click();
}

describe('material matching slot sharing', () => {
  // The click handlers are registered once on the list containers, so the DOM is
  // built once; every render replaces only the container contents.
  beforeAll(() => {
    buildDom();
    setupMaterialMatchingHandlers();
  });

  beforeEach(() => {
    const error = document.getElementById('material-matching-error');
    error?.classList.add('hidden');
    if (error) {
      error.textContent = '';
    }
    mockSendJobStartRequest.mockReset().mockResolvedValue(false);
    mockState.printerFeatures = { hasMaterialStation: true, hasMultiTool: false };
  });

  it('maps two tools to the same slot and keeps the slot selectable', () => {
    openDialog();

    mapTool(0, 1);
    expect(slotElement(1).classList.contains('in-use')).toBe(true);
    expect(slotElement(1).classList.contains('disabled')).toBe(false);

    mapTool(2, 1);

    expect(mockMatchingState.mappings.get(0).slotId).toBe(1);
    expect(mockMatchingState.mappings.get(2).slotId).toBe(1);
    expect(document.getElementById('material-matching-error')?.classList.contains('hidden')).toBe(true);
    expect(slotElement(1).dataset.toolIds).toBe('0,2');
    expect(slotElement(1).querySelector('.material-slot-material')?.textContent).toBe('PLA · Tool 1, Tool 3');
    expect(slotElement(2).querySelector('.material-slot-material')?.textContent).toBe('PLA');
    expect(document.querySelectorAll('.material-mapping-item')).toHaveLength(2);
  });

  it('enables Confirm and sends every mapping when four tools share two slots', async () => {
    openDialog();

    mapTool(0, 1);
    mapTool(1, 2);
    mapTool(2, 1);
    mapTool(3, 2);

    const confirm = document.getElementById('material-matching-confirm') as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);

    await confirmMaterialMatching();

    expect(mockSendJobStartRequest).toHaveBeenCalledTimes(1);
    const request = mockSendJobStartRequest.mock.calls[0][0];
    expect(request.materialMappings.map((m: { toolId: number; slotId: number }) => [m.toolId, m.slotId])).toEqual([
      [0, 1],
      [1, 2],
      [2, 1],
      [3, 2],
    ]);
  });

  it('remaps a tool to another slot instead of adding a second mapping', () => {
    openDialog();

    mapTool(0, 1);
    mapTool(0, 2);

    expect(mockMatchingState.mappings.size).toBe(1);
    expect(mockMatchingState.mappings.get(0).slotId).toBe(2);
    expect(slotElement(1).classList.contains('in-use')).toBe(false);
    expect(slotElement(2).dataset.toolIds).toBe('0');
  });

  it('still rejects a slot with another material and an empty slot', () => {
    openDialog();

    mapTool(0, 3);
    expect(document.getElementById('material-matching-error')?.textContent).toContain('Material mismatch');
    expect(mockMatchingState.mappings.size).toBe(0);

    clickTool(0);
    slotElement(4).click();
    expect(slotElement(4).classList.contains('disabled')).toBe(true);
    expect(mockMatchingState.mappings.size).toBe(0);
  });

  it('shows a non-blocking notice for a shared slot on a single-nozzle printer (AD5X)', () => {
    openDialog();
    const notice = document.getElementById('material-matching-shared-slot') as HTMLElement;

    mapTool(0, 1);
    expect(notice.classList.contains('hidden')).toBe(true);

    mapTool(1, 2);
    mapTool(2, 1);
    mapTool(3, 2);

    expect(notice.classList.contains('hidden')).toBe(false);
    const lines = Array.from(document.querySelectorAll('#material-matching-shared-slot-list > div')).map(
      (line) => line.textContent
    );
    expect(lines).toEqual([
      'Tools 1 and 3 use slot 1. The printer does a full filament change on that slot each time the print ' +
        'changes between these tools. This takes more time and uses some filament.',
      'Tools 2 and 4 use slot 2. The printer does a full filament change on that slot each time the print ' +
        'changes between these tools. This takes more time and uses some filament.',
    ]);
    expect((document.getElementById('material-matching-confirm') as HTMLButtonElement).disabled).toBe(false);

    // Moving a tool off the shared slot removes that slot's notice line.
    mapTool(2, 2);
    expect(document.querySelectorAll('#material-matching-shared-slot-list > div')).toHaveLength(1);
  });

  it('shows no shared slot notice on a tool changer (Creator 5 series)', () => {
    mockState.printerFeatures = { hasMaterialStation: true, hasMultiTool: true };
    openDialog();

    mapTool(0, 1);
    mapTool(2, 1);

    expect(document.getElementById('material-matching-shared-slot')?.classList.contains('hidden')).toBe(true);
    expect(document.querySelectorAll('#material-matching-shared-slot-list > div')).toHaveLength(0);
  });

  it('gives a tool that joins a slot the spool choice of that slot', () => {
    openDialog([{ id: 7, name: 'Black', vendor: null, material: 'PLA', remainingWeight: 500, archived: false }]);

    mapTool(0, 1);
    mockMatchingState.spoolChoices.set(0, 7);
    mapTool(2, 1);
    expect(mockMatchingState.spoolChoices.get(2)).toBe(7);

    // "Do not track" is a choice too, and it carries over the same way.
    mapTool(1, 2);
    mockMatchingState.spoolChoices.set(1, null);
    mapTool(3, 2);
    expect(mockMatchingState.spoolChoices.has(3)).toBe(true);
    expect(mockMatchingState.spoolChoices.get(3)).toBeNull();
  });
});
