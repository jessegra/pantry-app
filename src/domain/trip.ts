// Just-shopped walk (SPEC §4.6). Pure.
import type { InventorySection } from './inventory';
import { groupListByStore, isSetUp } from './rules';
import type { ID, Item, ListEntry, Store } from './types';

/** Every entry in list order: stores in order, then rows (checked ones included, at the end of their store). */
export function tripOrder(entries: ListEntry[], stores: Store[]): Array<ListEntry & { storeName: string }> {
  return groupListByStore(entries, stores).flatMap((g) => g.entries.map((e) => ({ ...e, storeName: g.name })));
}

/** "Continue through the house": remaining non-archived, set-up items, location by location. */
export function houseOrder(sections: InventorySection[], exclude: Set<ID>): Array<{ item: Item; where: string }> {
  return sections.flatMap((s) =>
    (s.kind === 'group'
      ? s.locations.map((l) => ({ l, where: `${s.group.name} · ${l.name}` }))
      : [{ l: s.location, where: s.location.name }]
    ).flatMap(({ l, where }) =>
      l.rows.filter((r) => isSetUp(r.item) && !exclude.has(r.item.id)).map((r) => ({ item: r.item, where })),
    ),
  );
}

export type TripResult =
  | { kind: 'bought'; entryId: ID; name: string; quantity: number; unit?: string; itemId?: ID }
  | { kind: 'skipped'; entryId: ID; name: string };

/** "4 items added to what's on hand. 1 skipped and still on the list." */
export function tripSummary(results: TripResult[]): string {
  const bought = results.filter((r) => r.kind === 'bought').length;
  const skipped = results.length - bought;
  const parts = [
    bought === 0
      ? 'Nothing logged from the list.'
      : `${bought} ${bought === 1 ? 'item' : 'items'} added to what's on hand.`,
  ];
  if (skipped) parts.push(`${skipped} skipped and still on the list.`);
  return parts.join(' ');
}

/** Bought things that aren't in the pantry: offer to add them (deduplicated, in order). */
export function untrackedPurchases(results: TripResult[]): string[] {
  const names = results.flatMap((r) => (r.kind === 'bought' && !r.itemId ? [r.name] : []));
  return [...new Set(names)];
}

/** Something bought that isn't in the pantry yet, waiting to be added or dismissed. */
export interface PutAwayEntry {
  name: string;
  quantity: number;
  unit?: string;
}

/** Bought things that aren't in the pantry, with how much was bought (one per name). */
export function untrackedItems(results: TripResult[]): PutAwayEntry[] {
  const out: PutAwayEntry[] = [];
  for (const r of results) {
    if (r.kind !== 'bought' || r.itemId) continue;
    const same = out.find((o) => o.name.toLocaleLowerCase() === r.name.toLocaleLowerCase());
    if (same) same.quantity += r.quantity;
    else out.push({ name: r.name, quantity: r.quantity, ...(r.unit && { unit: r.unit }) });
  }
  return out;
}

/**
 * The put-away list after another trip: new names are added at the end, a name that's
 * already waiting gets the new quantity added (same unit) or replaced (different unit).
 */
export function mergePutAway(waiting: PutAwayEntry[], more: PutAwayEntry[]): PutAwayEntry[] {
  const out = waiting.map((w) => ({ ...w }));
  for (const m of more) {
    const same = out.find((o) => o.name.toLocaleLowerCase() === m.name.toLocaleLowerCase());
    if (!same) out.push({ ...m });
    else if (same.unit === m.unit) same.quantity += m.quantity;
    else Object.assign(same, { quantity: m.quantity, unit: m.unit });
  }
  return out;
}
