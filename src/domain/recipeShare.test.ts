import { describe, expect, it } from 'vitest';
import { checkRecipe, pantryContext } from './recipeMatch';
import { acceptedOffers, asOffer, copyOf, offerKey, type FamilyRecipe } from './recipeShare';
import { seedItems, seedRecipes, seedStaples } from './seed';
import type { Item, Recipe } from './types';

// Their pantry links to items that don't exist here; names are what count.
const tacos = seedRecipes.find((r) => r.id === 'rc-tacos')!;
const theirs: Recipe = {
  ...tacos,
  shared: true,
  ingredients: tacos.ingredients.map((i) => (i.match === 'item' ? { ...i, itemId: `theirs-${i.itemId}` } : i)),
};
const offer: FamilyRecipe = { household: { id: '2', name: 'Sam’s apartment' }, recipe: theirs };
const ids = () => {
  let n = 0;
  return () => `new-${++n}`;
};

describe('a shared recipe in your pantry', () => {
  it('is matched to your own items by name', () => {
    const r = asOffer(offer, seedItems, seedStaples);
    const beans = r.ingredients.find((i) => i.name === 'black beans')!;
    expect(beans).toMatchObject({ match: 'item', itemId: 'it-blackbeans' });
    expect(r.ingredients.some((i) => i.itemId?.startsWith('theirs-'))).toBe(false);
    // So "Ready / Almost / Need more" is about your pantry.
    expect(checkRecipe(r, pantryContext(seedItems, seedStaples)).readiness).toBe('almost');
  });

  it('an ingredient you don’t stock counts as missing for you', () => {
    const noBeans: Item[] = seedItems.filter((i) => !i.name.startsWith('Black beans'));
    const r = asOffer(offer, noBeans, seedStaples);
    expect(r.ingredients.find((i) => i.name === 'black beans')).toMatchObject({ match: 'none' });
  });
});

describe('accepting it', () => {
  it('makes your own copy: new ids, your links, not shared onward, remembering whose it was', () => {
    const copy = copyOf(offer, [], seedItems, seedStaples, ids(), 5000);
    expect(copy).toMatchObject({
      id: 'new-1',
      name: 'Chicken tacos',
      createdAt: 5000,
      updatedAt: 5000,
      copiedFrom: { householdId: '2', householdName: 'Sam’s apartment', recipeId: 'rc-tacos' },
    });
    expect(copy.shared).toBeUndefined();
    expect(copy.ingredients.map((i) => i.id)).toEqual(copy.ingredients.map((_, k) => `new-${k + 2}`));
    expect(copy.ingredients.find((i) => i.name === 'chicken thighs')).toMatchObject({ itemId: 'it-chicken' });
    expect(copy.steps).toBe(tacos.steps);
  });

  it('a name you already use gets where it came from', () => {
    expect(copyOf(offer, seedRecipes, seedItems, seedStaples, ids(), 1).name).toBe(
      'Chicken tacos (from Sam’s apartment)',
    );
  });

  it('knows which offers you already have', () => {
    const copy = copyOf(offer, [], seedItems, seedStaples, ids(), 1);
    expect(acceptedOffers([...seedRecipes, copy])).toEqual(new Map([[offerKey('2', 'rc-tacos'), copy.id]]));
  });
});
