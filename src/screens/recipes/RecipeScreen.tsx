import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { lastListLocation } from '../../app/listMemory';
import { useRecipe, useSharedRecipe } from '../../data/hooks';
import { repo } from '../../data/repo';
import { useSyncStatus } from '../../data/sync';
import type { AmountCheck } from '../../domain/recipeAmount';
import type { IngredientStatus, RecipeCheck } from '../../domain/recipeMatch';
import { formatNumber, formatQuantity } from '../../domain/rules';
import { plural } from '../../domain/text';
import type { ID, Item, Recipe, RecipeIngredient } from '../../domain/types';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { ScreenBody } from '../../ui/Screen';
import { useWide } from '../../ui/useMediaQuery';
import { useSubmitOnce } from '../../ui/useSubmitOnce';
import styles from './Recipes.module.css';

const LABEL: Record<IngredientStatus | 'optional', string> = {
  have: 'Have',
  low: 'Low',
  short: 'Short',
  missing: 'Missing',
  staple: 'Staple',
  optional: 'Optional',
};

/** A recipe against the pantry (docs/RECIPES_PLAN.md). */
export function RecipeScreen() {
  const { id } = useParams();
  const data = useRecipe(id);
  const sync = useSyncStatus();
  const [added, setAdded] = useState<string[] | null>(null);
  const [busy, submit] = useSubmitOnce();

  if (data === undefined) return <TopBar />;
  if (data === null) return <Gone />;

  const { recipe, check, itemsById, toAdd } = data;
  const missing = check.missing.length;
  // Sharing needs sync: it's other households on the server who see it.
  const canShare = !!sync.household;

  return (
    <>
      <TopBar editId={recipe.id} />
      <ScreenBody>
        <RecipeHead recipe={recipe}>
          {recipe.copiedFrom && (
            <p className={styles.muted}>
              Accepted from {recipe.copiedFrom.householdName}: this copy is yours to change.
            </p>
          )}
        </RecipeHead>

        <Summary check={check}>
          {toAdd.length > 0 && (
            <Button
              className={styles.summaryAction}
              size={44}
              disabled={busy}
              onClick={() =>
                void submit(async () => {
                  setAdded((await repo.addRecipeMissingToList(recipe.id)).added);
                })
              }
            >
              Add missing to list
            </Button>
          )}
          {missing > 0 && toAdd.length === 0 && !added && (
            <p className={styles.summaryText}>Everything missing is already on the shopping list.</p>
          )}
          {added && (
            <p className={styles.summaryText} role="status">
              {added.length ? `Added ${added.join(', ')} to the list. ` : 'Nothing new to add. '}
              <Link to="/list">View list</Link>
            </p>
          )}
        </Summary>

        <Ingredients recipe={recipe} check={check} itemsById={itemsById} />
        <StepsAndNotes recipe={recipe} />

        {canShare && (
          <div className={styles.shareBox}>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={!!recipe.shared}
                onChange={(e) => void repo.setRecipeShared(recipe.id, e.target.checked)}
                aria-describedby="share-hint"
              />
              <span>Share with family</span>
            </label>
            <p id="share-hint" className={styles.hint}>
              {recipe.shared
                ? 'Other households in your family can see it and add a copy to their recipes. They can’t change yours.'
                : 'Lets the other households in your family see it and add a copy to their recipes.'}
            </p>
          </div>
        )}
      </ScreenBody>
    </>
  );
}

/** Another household's shared recipe: read it, check it against your pantry, accept a copy. */
export function SharedRecipeScreen() {
  const { householdId, id } = useParams();
  const data = useSharedRecipe(householdId, id);
  const navigate = useNavigate();
  const [busy, submit] = useSubmitOnce();

  if (data === undefined) return <TopBar />;
  if (data === null) return <Gone text="This recipe isn’t shared any more." />;

  const { recipe, check, itemsById, household, acceptedId } = data;
  const accept = () =>
    submit(async () => {
      const copy = await repo.acceptSharedRecipe(household.id, recipe.id);
      if (copy) navigate(`/recipe/${copy}`, { replace: true });
    });

  return (
    <>
      <TopBar />
      <ScreenBody>
        <RecipeHead recipe={recipe}>
          <p className={styles.sharedBy}>Shared by {household.name}</p>
        </RecipeHead>

        <div className={styles.acceptBox}>
          {acceptedId ? (
            <Link to={`/recipe/${acceptedId}`}>It’s in your recipes</Link>
          ) : (
            <>
              <p className={styles.summaryText}>
                You can’t change it here. Accept it to add your own copy to your recipes, to change if you like.
              </p>
              <Button className={styles.summaryAction} size={44} onClick={() => void accept()} disabled={busy}>
                Accept: add to my recipes
              </Button>
            </>
          )}
        </div>

        <Summary check={check} />
        <Ingredients recipe={recipe} check={check} itemsById={itemsById} />
        <StepsAndNotes recipe={recipe} />
      </ScreenBody>
    </>
  );
}

// ---------- Parts both use ----------

function Gone({ text = 'This recipe no longer exists.' }: { text?: string }) {
  return (
    <>
      <TopBar />
      <ScreenBody>
        <p className={styles.noResults}>{text}</p>
      </ScreenBody>
    </>
  );
}

function RecipeHead({ recipe, children }: { recipe: Recipe; children?: ReactNode }) {
  const meta = [recipe.tags.join(' · '), recipe.servings ? `Serves ${recipe.servings}` : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <div className={styles.head}>
      <h1 className={styles.title}>{recipe.name}</h1>
      {meta && <p className={styles.muted}>{meta}</p>}
      {sourceHost(recipe.sourceUrl) && (
        <a href={recipe.sourceUrl} target="_blank" rel="noopener noreferrer" className={styles.source}>
          From {sourceHost(recipe.sourceUrl)}
        </a>
      )}
      {children}
    </div>
  );
}

function Summary({ check, children }: { check: RecipeCheck; children?: ReactNode }) {
  const missing = check.missing.length;
  const short = check.missing.filter((i) => check.status.get(i.id) === 'short').length;
  return (
    <div className={styles.summary} data-readiness={check.readiness}>
      <p className={styles.summaryTitle}>
        {check.readiness === 'ready' ? 'Ready to make' : summaryTitle(missing - short, short)}
      </p>
      {check.low.length > 0 && (
        <p className={styles.summaryText}>Running low: {check.low.map((i) => i.name).join(', ')}</p>
      )}
      {children}
    </div>
  );
}

function Ingredients({ recipe, check, itemsById }: { recipe: Recipe; check: RecipeCheck; itemsById: Map<ID, Item> }) {
  const statusOf = (ing: RecipeIngredient): IngredientStatus | 'optional' => {
    const s = check.status.get(ing.id) ?? 'missing';
    return s === 'missing' && ing.optional ? 'optional' : s;
  };
  return (
    <section aria-labelledby="ri-h">
      <h2 id="ri-h" className={styles.sectionLabel}>
        Ingredients
      </h2>
      <ul className={styles.ingredients}>
        {recipe.ingredients.map((ing) => {
          const status = statusOf(ing);
          const item = ing.match === 'item' && ing.itemId ? itemsById.get(ing.itemId) : undefined;
          const subs = (ing.substituteIds ?? []).map((sid) => itemsById.get(sid)).filter((s) => !!s);
          const note = amountNote(check.amounts.get(ing.id));
          return (
            <li key={ing.id} className={styles.ingredient}>
              <span className={styles.mark} data-status={status}>
                {LABEL[status]}
              </span>
              <span className={styles.ingText}>
                <span>{ing.text}</span>
                {note && (
                  <span className={styles.amountNote} data-kind={check.amounts.get(ing.id)!.kind}>
                    {note}
                  </span>
                )}
                {(item || subs.length > 0) && (
                  <span className={styles.ingLink}>
                    {item && (
                      <Link to={`/item/${item.id}`} className={styles.inlineLink}>
                        {item.name}
                      </Link>
                    )}
                    {subs.map((s) => (
                      <span key={s.id}>
                        {' or '}
                        <Link to={`/item/${s.id}`} className={styles.inlineLink}>
                          {s.name}
                        </Link>
                      </span>
                    ))}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StepsAndNotes({ recipe }: { recipe: Recipe }) {
  return (
    <>
      {recipe.steps && (
        <section aria-labelledby="rs-steps">
          <h2 id="rs-steps" className={styles.sectionLabel}>
            Steps
          </h2>
          <p className={styles.prose}>{recipe.steps}</p>
        </section>
      )}
      {recipe.notes && (
        <section aria-labelledby="rs-notes">
          <h2 id="rs-notes" className={styles.sectionLabel}>
            Notes
          </h2>
          <p className={styles.prose}>{recipe.notes}</p>
        </section>
      )}
    </>
  );
}

/** "Missing 2 ingredients", "Not enough of 1 ingredient", "Missing 1 ingredient, not enough of 1". */
function summaryTitle(missing: number, short: number): string {
  if (!short) return `Missing ${plural(missing, 'ingredient')}`;
  if (!missing) return `Not enough of ${plural(short, 'ingredient')}`;
  return `Missing ${plural(missing, 'ingredient')}, not enough of ${short}`;
}

/** "Have 1 cup of 2", or why the amount wasn't compared. Nothing when there's enough. */
function amountNote(a: AmountCheck | undefined): string | null {
  if (!a || a.kind === 'enough') return null;
  if (a.kind === 'unknown') return `Amount not compared (${a.recipeUnit} vs ${a.itemUnit})`;
  const unit = a.unit === 'each' ? undefined : a.unit;
  return `Have ${unit ? formatQuantity(a.have, unit) : formatNumber(a.have)} of ${formatNumber(a.need)}`;
}

/** "allrecipes.com" for an imported recipe's page; nothing for anything but a web address. */
function sourceHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

function TopBar({ editId }: { editId?: string }) {
  const wide = useWide();
  const list = lastListLocation();
  return (
    <header className={styles.topBar}>
      {wide ? (
        <Link to={`${list.pathname}${list.search}`} className={styles.back}>
          Close
        </Link>
      ) : (
        <Link to="/recipes" className={styles.back}>
          <Icon name="chevronLeft" size={20} strokeWidth={2} />
          Recipes
        </Link>
      )}
      {editId && (
        <Link to={`/recipe/${editId}/edit`} className={styles.edit}>
          Edit
        </Link>
      )}
    </header>
  );
}
