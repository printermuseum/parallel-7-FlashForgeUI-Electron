/**
 * @fileoverview Tests for the slot sharing rules of the material matching dialogs.
 *
 * The desktop dialog and the WebUI each have a copy of these rules (separate
 * bundles), so every case runs against both copies to keep them the same.
 */

import * as desktopRules from '../../../../../renderer/src/ui/material-matching-dialog/slot-usage.js';
import * as webRules from '../material-slot-usage.js';

describe.each([
  ['desktop dialog', desktopRules],
  ['WebUI', webRules],
])('slot sharing rules (%s)', (_label, rules) => {
  const mappings = [
    { toolId: 2, slotId: 1 },
    { toolId: 1, slotId: 2 },
    { toolId: 0, slotId: 1 },
    { toolId: 3, slotId: 2 },
  ];

  it('lists every tool that uses a slot, in tool order', () => {
    expect(rules.toolsUsingSlot(mappings, 1)).toEqual([0, 2]);
    expect(rules.toolsUsingSlot(mappings, 2)).toEqual([1, 3]);
    expect(rules.toolsUsingSlot(mappings, 4)).toEqual([]);
  });

  it('labels a slot with its material and the tools that use it (1-based)', () => {
    expect(rules.describeSlotMaterial('PLA', [0, 2])).toBe('PLA · Tool 1, Tool 3');
    expect(rules.describeSlotMaterial('PETG', [])).toBe('PETG');
    expect(rules.describeSlotMaterial(null, [1])).toBe('Unknown · Tool 2');
  });

  it('names tools in words', () => {
    expect(rules.describeToolList([0])).toBe('Tool 1');
    expect(rules.describeToolList([0, 2])).toBe('Tools 1 and 3');
    expect(rules.describeToolList([0, 1, 3])).toBe('Tools 1, 2 and 4');
  });

  it('gives one shared slot notice per slot that feeds more than one tool, in slot order', () => {
    const notices = rules.sharedSlotNotices([...mappings, { toolId: 4, slotId: 3 }]);
    expect(notices).toEqual([
      'Tools 1 and 3 use slot 1. The printer does a full filament change on that slot each time the print ' +
        'changes between these tools. This takes more time and uses some filament.',
      'Tools 2 and 4 use slot 2. The printer does a full filament change on that slot each time the print ' +
        'changes between these tools. This takes more time and uses some filament.',
    ]);
    expect(rules.sharedSlotNotices([{ toolId: 0, slotId: 1 }])).toEqual([]);
  });

  it('takes over the spool choice of another tool on the same slot', () => {
    const choices = new Map<number, number | null>([
      [2, 42],
      [1, null],
    ]);
    expect(rules.sharedSlotSpoolChoice(mappings, choices, 0, 1)).toBe(42);
    expect(rules.sharedSlotSpoolChoice(mappings, choices, 3, 2)).toBeNull();
  });

  it('has no spool choice to take over when no other tool on the slot has one', () => {
    const choices = new Map<number, number | null>([[0, 5]]);
    // Tool 0 is the only tool with a choice; its own choice is not "shared".
    expect(rules.sharedSlotSpoolChoice(mappings, choices, 0, 1)).toBeUndefined();
    expect(rules.sharedSlotSpoolChoice(mappings, choices, 3, 2)).toBeUndefined();
  });
});
