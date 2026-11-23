/**
 * @fileoverview Slot sharing rules for the WebUI material matching dialog.
 *
 * A material station slot can feed more than one tool. A four-colour file that
 * prints black, white, black, white needs only one black and one white spool, so
 * two tools map to each of those slots. Each tool still has exactly one mapping.
 *
 * These helpers say which tools use a slot, build the slot label that lists them,
 * build the AD5X notice for a shared slot, and pick the Spoolman spool choice a
 * tool takes over from a tool that already prints from the same slot (same slot =
 * same physical spool).
 *
 * The desktop dialog has a copy of these rules in
 * src/renderer/src/ui/material-matching-dialog/slot-usage.ts. The two run in
 * separate bundles, so the code is duplicated on purpose; change both (and the
 * FlashForgeWebUI copy of this file).
 */

/** The part of a mapping these rules need. */
export interface ToolSlotPair {
  readonly toolId: number;
  readonly slotId: number;
}

/**
 * Tools (0-based ids) that are mapped to a slot, in ascending order.
 *
 * @param mappings - Current mappings
 * @param slotId - Slot to look up (1-based)
 */
export function toolsUsingSlot(mappings: Iterable<ToolSlotPair>, slotId: number): number[] {
  const toolIds: number[] = [];
  for (const mapping of mappings) {
    if (mapping.slotId === slotId) {
      toolIds.push(mapping.toolId);
    }
  }
  return toolIds.sort((a, b) => a - b);
}

/**
 * Slot label text: the material, then the tools that use the slot.
 * For example "PLA · Tool 1, Tool 3", or "PLA" when no tool uses it.
 *
 * @param materialType - Material loaded in the slot
 * @param toolIds - 0-based ids of the tools that use the slot
 */
export function describeSlotMaterial(materialType: string | null, toolIds: readonly number[]): string {
  const material = materialType || 'Unknown';
  if (toolIds.length === 0) {
    return material;
  }
  return `${material} · ${toolIds.map((toolId) => `Tool ${toolId + 1}`).join(', ')}`;
}

/**
 * Spool choice that a tool takes over when it is mapped to a slot.
 *
 * Tools that share a slot print from the same physical spool, so the spool the
 * user chose for another tool on that slot is the right default. The result is
 * undefined when no other tool on the slot has a spool choice yet.
 *
 * @param mappings - Current mappings, including the new one
 * @param spoolChoices - Spool choice per tool: a spool id, or null for "do not track"
 * @param toolId - Tool that was just mapped
 * @param slotId - Slot the tool was mapped to
 */
export function sharedSlotSpoolChoice(
  mappings: Iterable<ToolSlotPair>,
  spoolChoices: ReadonlyMap<number, number | null>,
  toolId: number,
  slotId: number
): number | null | undefined {
  for (const otherToolId of toolsUsingSlot(mappings, slotId)) {
    if (otherToolId !== toolId && spoolChoices.has(otherToolId)) {
      return spoolChoices.get(otherToolId);
    }
  }
  return undefined;
}

/**
 * Tool list in words: "Tool 1", "Tools 1 and 3", "Tools 1, 2 and 4".
 *
 * @param toolIds - 0-based tool ids, in the order to show
 */
export function describeToolList(toolIds: readonly number[]): string {
  const names = toolIds.map((toolId) => String(toolId + 1));
  if (names.length <= 1) {
    return `Tool ${names.join('')}`;
  }
  return `Tools ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Notices for slots that feed more than one tool, one per shared slot, in slot order.
 *
 * Show them only on a printer with one nozzle fed by the material station (AD5X).
 * There the printer unloads and loads the filament of the slot each time the print
 * changes between the tools that share it. A tool changer (Creator 5 series) keeps
 * the filament in its tool heads, so it needs no notice. The notice never blocks the
 * mapping.
 *
 * @param mappings - Current mappings
 */
export function sharedSlotNotices(mappings: Iterable<ToolSlotPair>): string[] {
  const all = Array.from(mappings);
  const slotIds = Array.from(new Set(all.map((mapping) => mapping.slotId))).sort((a, b) => a - b);
  const notices: string[] = [];
  for (const slotId of slotIds) {
    const toolIds = toolsUsingSlot(all, slotId);
    if (toolIds.length > 1) {
      notices.push(
        `${describeToolList(toolIds)} use slot ${slotId}. The printer does a full filament change on that slot ` +
          'each time the print changes between these tools. This takes more time and uses some filament.'
      );
    }
  }
  return notices;
}
