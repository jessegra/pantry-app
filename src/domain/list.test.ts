import { describe, expect, it } from 'vitest';
import { autoReason, exportLine, exportList, exportText, parseListInput } from './list';
import { groupListByStore } from './rules';
import { seedItems, seedListEntries, seedStores } from './seed';

const byId = (id: string) => seedItems.find((i) => i.id === id)!;

describe('parseListInput', () => {
  it('reads a leading quantity', () => {
    expect(parseListInput('4 lemons')).toEqual({ name: 'Lemons', quantity: 4, unit: undefined });
    expect(parseListInput('  dish soap ')).toEqual({ name: 'Dish soap' });
    expect(parseListInput('7up')).toEqual({ name: '7up' });
    expect(parseListInput('2')).toEqual({ name: '2' });
  });

  it('reads a unit after the quantity', () => {
    expect(parseListInput('2 lb ground beef')).toEqual({ name: 'Ground beef', quantity: 2, unit: 'lb' });
    expect(parseListInput('3 cans of tomatoes')).toEqual({ name: 'Tomatoes', quantity: 3, unit: 'can' });
    expect(parseListInput('1½ bags rice')).toEqual({ name: 'Rice', quantity: 1.5, unit: 'bag' });
    expect(parseListInput('2 boxes')).toEqual({ name: 'Boxes', quantity: 2, unit: undefined });
  });
});

describe('autoReason', () => {
  it('says why and to what', () => {
    expect(autoReason(byId('it-chicken'))).toBe('low, back to 4 lb');
    expect(autoReason(byId('it-coffee'))).toBe('low, back to 2 bags');
    expect(autoReason({ ...byId('it-milk'), amount: 0 })).toBe('out, back to 2 gal');
    expect(autoReason(byId('it-rice'))).toBe('');
  });
});

describe('export', () => {
  const stores = seedStores;
  const groups = groupListByStore(seedListEntries, stores);
  const itemsById = new Map(seedItems.map((i) => [i.id, i]));

  it('lists what is still to get, store by store', () => {
    expect(exportText(exportList(groups, 'all', itemsById))).toBe(
      [
        'Costco',
        '- Chicken thighs (3 lb)',
        '',
        "Trader Joe's",
        '- Coffee beans (2 bags)',
        '- Tortillas (1 pack)',
        '',
        'Unassigned',
        '- Dish soap',
      ].join('\n'),
    );
  });

  it('one store, optionally with what has it as the backup store', () => {
    expect(exportList(groups, 'st-costco', itemsById)).toEqual([{ title: 'Costco', lines: ['Chicken thighs (3 lb)'] }]);
    // Chicken thighs and Coffee beans have Fred Meyer as their backup store.
    expect(exportList(groups, 'st-fredmeyer', itemsById, true)).toEqual([
      {
        title: 'Also from here (backup store)',
        lines: ['Chicken thighs (3 lb), usually from Costco', "Coffee beans (2 bags), usually from Trader Joe's"],
      },
    ]);
    expect(exportList(groups, 'st-fredmeyer', itemsById)).toEqual([]); // only the checked Lemons there
  });

  it('a line says how many only when it matters', () => {
    expect(exportLine('Dish soap', 1)).toBe('Dish soap');
    expect(exportLine('Lemons', 4)).toBe('Lemons (4)');
    expect(exportLine('Milk', 1, 'gal')).toBe('Milk (1 gal)');
  });
});
