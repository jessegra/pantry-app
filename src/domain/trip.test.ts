import { describe, expect, it } from 'vitest';
import { buildInventory } from './inventory';
import { seedGroups, seedItems, seedListEntries, seedLocations, seedStores } from './seed';
import {
  houseOrder,
  mergePutAway,
  tripOrder,
  tripSummary,
  untrackedItems,
  untrackedPurchases,
  type TripResult,
} from './trip';

describe('tripOrder', () => {
  it('walks stores in order, including checked entries, Unassigned last', () => {
    expect(tripOrder(seedListEntries, seedStores).map((e) => `${e.storeName}: ${e.name}`)).toEqual([
      'Costco: Chicken thighs',
      'Fred Meyer: Lemons',
      "Trader Joe's: Coffee beans",
      "Trader Joe's: Tortillas",
      'Unassigned: Dish soap',
    ]);
  });
});

describe('houseOrder', () => {
  it('walks set-up items location by location, skipping ones already logged', () => {
    const sections = buildInventory(seedGroups, seedLocations, seedItems, []);
    const walk = houseOrder(sections, new Set(['it-chicken', 'it-coffee']));
    expect(walk.map((w) => w.item.name)).toEqual([
      'Milk',
      'Eggs',
      'Black beans, opened',
      'Butter',
      'Frozen peas',
      'Black beans', // Rice is not set up
      'Flour',
      'Olive oil',
    ]);
    expect(walk[5].where).toBe('Pantry · Shelf 1');
  });
});

describe('summary', () => {
  const results: TripResult[] = [
    { kind: 'bought', entryId: 'a', name: 'Chicken thighs', quantity: 3, unit: 'lb', itemId: 'it-chicken' },
    { kind: 'bought', entryId: 'b', name: 'Lemons', quantity: 4 },
    { kind: 'bought', entryId: 'c', name: 'Tortillas', quantity: 1, unit: 'pack' },
    { kind: 'skipped', entryId: 'd', name: 'Dish soap' },
  ];
  it('counts bought and skipped', () => {
    expect(tripSummary(results)).toBe("3 items added to what's on hand. 1 skipped and still on the list.");
    expect(tripSummary([results[3]])).toBe('Nothing logged from the list. 1 skipped and still on the list.');
  });
  it('lists untracked purchases', () => {
    expect(untrackedPurchases(results)).toEqual(['Lemons', 'Tortillas']);
  });
});

describe('put away', () => {
  const bought = (name: string, quantity: number, unit?: string, itemId?: string): TripResult => ({
    kind: 'bought',
    entryId: name,
    name,
    quantity,
    ...(unit && { unit }),
    ...(itemId && { itemId }),
  });

  it('lists bought things that aren’t in the pantry, with how much', () => {
    expect(
      untrackedItems([
        bought('Paper towels', 2, 'pack'),
        bought('Milk', 1, 'gal', 'it-milk'),
        { kind: 'skipped', entryId: 'x', name: 'Lemons' },
        bought('paper towels', 1, 'pack'),
        bought('Saffron', 1),
      ]),
    ).toEqual([
      { name: 'Paper towels', quantity: 3, unit: 'pack' },
      { name: 'Saffron', quantity: 1 },
    ]);
  });

  it('a later trip adds to what’s still waiting', () => {
    const waiting = [{ name: 'Paper towels', quantity: 2, unit: 'pack' }];
    expect(
      mergePutAway(waiting, [
        { name: 'paper towels', quantity: 1, unit: 'pack' },
        { name: 'Saffron', quantity: 1 },
      ]),
    ).toEqual([
      { name: 'Paper towels', quantity: 3, unit: 'pack' },
      { name: 'Saffron', quantity: 1 },
    ]);
    expect(mergePutAway(waiting, [{ name: 'Paper towels', quantity: 6, unit: 'roll' }])).toEqual([
      { name: 'Paper towels', quantity: 6, unit: 'roll' },
    ]);
    expect(waiting).toEqual([{ name: 'Paper towels', quantity: 2, unit: 'pack' }]); // untouched
  });
});
