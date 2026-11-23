// Shopping list helpers (SPEC §4.5). Pure.
import { nameFromQuery } from './quickAdd';
import { formatQuantity, getStatus, isSetUp } from './rules';
import type { StoreGroup } from './rules';
import type { ID, Item, ListEntry } from './types';
import { ITEM_UNITS, MEASURE_UNITS } from './units';

const GLYPHS: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75 };
const UNIT_WORDS = new Map<string, string>(
  [...ITEM_UNITS, ...MEASURE_UNITS].flatMap((u) => [
    [u, u],
    [`${u}s`, u],
    [`${u}es`, u],
  ]),
);

export interface ParsedListInput {
  name: string;
  quantity?: number;
  unit?: string;
}

/**
 * "4 lemons" -> 4 Lemons. "2 lb ground beef" -> 2 lb Ground beef. "1½ bags rice" -> 1.5 bag Rice.
 * Anything else is just a name.
 */
export function parseListInput(text: string): ParsedListInput {
  const t = text.trim().replace(/\s+/g, ' ');
  const m = t.match(/^(\d+(?:[.,]\d+)?)?([¼½¾])?\s+(.*)$/); // the space keeps "7up" a name
  if (!m || (!m[1] && !m[2]) || !m[3]) return { name: nameFromQuery(t) };
  const quantity = (m[1] ? parseFloat(m[1].replace(',', '.')) : 0) + (m[2] ? GLYPHS[m[2]] : 0);
  let rest = m[3];
  let unit: string | undefined;
  const [first, ...others] = rest.split(' ');
  const asUnit = UNIT_WORDS.get(first.toLowerCase());
  if (asUnit && others.length) {
    unit = asUnit;
    rest = others.join(' ').replace(/^of /i, '');
  }
  return { name: nameFromQuery(rest), quantity: quantity > 0 ? quantity : undefined, unit };
}

/** Second line on auto rows: "low, back to 4 lb". */
export function autoReason(item: Item | undefined): string {
  if (!item || !isSetUp(item)) return '';
  const s = getStatus(item);
  const state = s === 'out' ? 'out' : s === 'low' ? 'low' : 'topped up';
  return `${state}, back to ${formatQuantity(item.par!, item.unit)}`;
}

// ---------- Export (owner request: by store, for any app; later Instacart) ----------

export interface ExportSection {
  title: string;
  lines: string[];
}

/** "Chicken thighs (3 lb)", "Lemons (4)", "Dish soap". */
export function exportLine(name: string, quantity: number, unit?: string): string {
  return unit || quantity !== 1 ? `${name} (${formatQuantity(quantity, unit)})` : name;
}

/**
 * What's still to get, as text sections: every store, or one store. With one store,
 * `withBackup` adds what's listed elsewhere but has this store as its backup ("usually
 * from Costco"), for when this is the only stop.
 */
export function exportList(
  groups: StoreGroup[],
  store: ID | null | 'all',
  itemsById: Map<ID, Item>,
  withBackup = false,
): ExportSection[] {
  const lines = (entries: ListEntry[]) =>
    entries.filter((e) => !e.checked).map((e) => exportLine(e.name, e.quantity, e.unit));
  if (store === 'all') {
    return groups.map((g) => ({ title: g.name, lines: lines(g.entries) })).filter((s) => s.lines.length);
  }
  const here = groups.find((g) => g.storeId === store);
  const out: ExportSection[] = here ? [{ title: here.name, lines: lines(here.entries) }] : [];
  if (withBackup && store !== null) {
    const extra = groups
      .filter((g) => g.storeId !== store)
      .flatMap((g) =>
        g.entries
          .filter((e) => !e.checked && e.itemId && itemsById.get(e.itemId)?.secondaryStoreId === store)
          .map((e) => `${exportLine(e.name, e.quantity, e.unit)}, usually from ${g.name}`),
      );
    if (extra.length) out.push({ title: 'Also from here (backup store)', lines: extra });
  }
  return out.filter((s) => s.lines.length);
}

/** Plain text for messages and notes apps. */
export function exportText(sections: ExportSection[]): string {
  return sections.map((s) => [s.title, ...s.lines.map((l) => `- ${l}`)].join('\n')).join('\n\n');
}
