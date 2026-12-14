// Family recipes (docs/FAMILY_PLAN.md, step 3). Pure.
// Another household's shared recipe can be read, checked against your own pantry,
// and accepted: a copy into your own library that you can change. The original is
// only ever changed by the household that shared it.
import { autoMatch } from './recipeMatch';
import { nameKey } from './text';
import type { ID, Item, Recipe, RecipeIngredient, Staple } from './types';

/** A recipe another household in the family shares. */
export interface FamilyRecipe {
  household: { id: ID; name: string };
  recipe: Recipe;
}

/** "household/recipe": how an offer is told apart (ids are only unique within a household). */
export const offerKey = (householdId: ID, recipeId: ID) => `${householdId}/${recipeId}`;

/**
 * Their links mean nothing in your pantry: each ingredient is matched to yours by name
 * (clear matches and staples only; anything unsure counts as missing, as it would
 * before the ingredient check).
 */
export function relink(ingredients: RecipeIngredient[], items: Item[], staples: Staple[]): RecipeIngredient[] {
  return ingredients.map((ing) => {
    const { itemId: _i, substituteIds: _s, ...rest } = ing;
    void _i;
    void _s;
    if (ing.match === 'staple') return { ...rest, match: 'staple' };
    const m = autoMatch(ing.name, items, staples);
    if (m.needsReview) return { ...rest, match: 'none' };
    return { ...rest, match: m.match, ...(m.itemId && { itemId: m.itemId }) };
  });
}

/** Their recipe as it reads against your pantry (for the "Shared with you" checks). */
export function asOffer(offer: FamilyRecipe, items: Item[], staples: Staple[]): Recipe {
  return { ...offer.recipe, ingredients: relink(offer.recipe.ingredients, items, staples) };
}

/** Which offers you've already accepted (your copies remember where they came from). */
export function acceptedOffers(own: Recipe[]): Map<string, ID> {
  return new Map(
    own.flatMap((r) => (r.copiedFrom ? [[offerKey(r.copiedFrom.householdId, r.copiedFrom.recipeId), r.id]] : [])),
  );
}

/**
 * Your copy of a shared recipe: a new id, linked to your pantry, not shared onward,
 * remembering where it came from. A name you already use gets "(from Sam's
 * apartment)" added, so nothing of yours is overwritten or doubled.
 */
export function copyOf(
  offer: FamilyRecipe,
  own: Recipe[],
  items: Item[],
  staples: Staple[],
  newId: () => ID,
  now: number,
): Recipe {
  const { recipe, household } = offer;
  const taken = new Set(own.map((r) => nameKey(r.name)));
  const name = taken.has(nameKey(recipe.name)) ? `${recipe.name} (from ${household.name})` : recipe.name;
  const {
    shared: _shared,
    copiedFrom: _from,
    createdBy: _cb,
    updatedBy: _ub,
    ...rest
  } = recipe as Recipe & { createdBy?: string; updatedBy?: string };
  void _shared;
  void _from;
  void _cb;
  void _ub;
  return {
    ...rest,
    id: newId(),
    name,
    ingredients: relink(recipe.ingredients, items, staples).map((i) => ({ ...i, id: newId() })),
    copiedFrom: { householdId: household.id, householdName: household.name, recipeId: recipe.id },
    createdAt: now,
    updatedAt: now,
  };
}
