// Family recipes (docs/FAMILY_PLAN.md, step 3): share one, and another household sees
// it, checks it against its own pantry, and accepts a copy. Against the fake server.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../../app/App';
import { resetNagSession } from '../../app/nag';
import { PantryDB } from '../../data/db';
import { repo, Repo } from '../../data/repo';
import { getSync, setSync } from '../../data/sync';
import { SyncEngine } from '../../data/sync/engine';
import { FakeSyncApi } from '../../data/sync/fakeApi';

const PASSWORD = 'test-household-password';
let server: FakeSyncApi;

afterEach(() => getSync().idle());

beforeEach(async () => {
  localStorage.clear();
  resetNagSession();
  await Promise.all(repo.db.tables.map((t) => t.clear()));
  await repo.loadSampleData();
  server = new FakeSyncApi(PASSWORD);
  // A phone that isn't connected, unless a test connects it.
  const engine = new SyncEngine(repo.db, server);
  setSync(engine);
  await engine.load();
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

/** The parents' phone: household 1, with the sample recipes. */
async function parents() {
  const db = new PantryDB(`parents-${crypto.randomUUID()}`);
  const r = new Repo(db);
  await r.loadSampleData();
  const sync = new SyncEngine(db, server);
  await sync.signIn('Owner', PASSWORD, 'Parents’ phone');
  await sync.startWithThisDevice();
  return { repo: r, sync };
}

/** This phone: Sam's own household, started from the parents' code. */
async function samHere(code: string) {
  const engine = new SyncEngine(repo.db, server);
  setSync(engine);
  await engine.load();
  await engine.join(code, 'sams-password', 'Sam’s phone', undefined, { name: 'Sam', household: 'Sam’s apartment' });
  await engine.startWithThisDevice();
  return engine;
}

describe('sharing a recipe', () => {
  it('a switch on your own recipe; off by default', async () => {
    const user = userEvent.setup();
    const engine = new SyncEngine(repo.db, server);
    setSync(engine);
    await engine.load();
    await engine.signIn('Owner', PASSWORD, 'Phone');
    await engine.startWithThisDevice();
    renderAt('/recipe/rc-waffles');
    const sw = await screen.findByRole('checkbox', { name: 'Share with family' });
    expect(sw).not.toBeChecked();
    await user.click(sw);
    await waitFor(async () => expect((await repo.db.recipes.get('rc-waffles'))!.shared).toBe(true));
    expect(screen.getByText(/They can’t change yours/)).toBeInTheDocument();
  });

  it('isn’t offered on a phone that doesn’t sync', async () => {
    renderAt('/recipe/rc-waffles');
    await screen.findByRole('heading', { level: 1, name: 'Waffles' });
    expect(screen.queryByRole('checkbox', { name: 'Share with family' })).toBeNull();
  });
});

describe('a recipe shared with you', () => {
  it('shows under Shared with you, checked against your pantry, and accepting makes your own copy', async () => {
    const user = userEvent.setup();
    const p = await parents();
    await p.repo.saveRecipe({
      name: 'Grandma’s chili',
      tags: ['dinner'],
      ingredients: [
        { id: 'a', text: '1 lb chicken thighs', name: 'chicken thighs', match: 'none' },
        { id: 'b', text: '2 cans black beans', name: 'black beans', match: 'none' },
        { id: 'c', text: '1 tbsp chili powder', name: 'chili powder', match: 'none' },
      ],
      steps: 'Simmer an hour.',
    });
    const chili = (await p.repo.db.recipes.toArray()).find((r) => r.name === 'Grandma’s chili')!;
    await p.repo.setRecipeShared(chili.id, true);
    await p.sync.syncNow();
    const sam = await samHere((await p.sync.inviteHousehold()).code);
    await sam.syncNow();

    renderAt('/recipes');
    const shared = await screen.findByRole('region', { name: /^Shared with you/ });
    const row = within(shared).getByRole('link', { name: /Grandma’s chili/ });
    expect(row).toHaveTextContent('from Home');
    expect(row).toHaveTextContent('Missing: chili powder'); // Sam's pantry (the sample one) has the rest
    // The parents' unshared sample recipes aren't offered.
    expect(within(shared).getAllByRole('link')).toHaveLength(1);

    await user.click(row);
    expect(await screen.findByText('Shared by Home')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull(); // can't be changed here
    expect(screen.getByRole('link', { name: 'Black beans' })).toHaveAttribute('href', '/item/it-blackbeans');

    await user.click(screen.getByRole('button', { name: 'Accept: add to my recipes' }));
    expect(await screen.findByText(/Accepted from Home: this copy is yours to change./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit' })).toBeInTheDocument();
    const copy = (await repo.db.recipes.toArray()).find((r) => r.name === 'Grandma’s chili')!;
    expect(copy).toMatchObject({ copiedFrom: { householdId: '1', householdName: 'Home', recipeId: chili.id } });
    expect(copy.shared).toBeUndefined();
    expect(copy.id).not.toBe(chili.id);

    // Accepted: it leaves "Shared with you".
    await user.click(screen.getByRole('link', { name: 'Recipes' }));
    await screen.findByRole('heading', { level: 1, name: 'Recipes' });
    expect(screen.queryByRole('region', { name: /^Shared with you/ })).toBeNull();

    // Sam's copy changes; the parents' original doesn't.
    await repo.saveRecipe({ ...copy, name: 'Sam’s chili' }, copy.id);
    await sam.syncNow();
    await p.sync.syncNow();
    expect((await p.repo.db.recipes.get(chili.id))!.name).toBe('Grandma’s chili');
  });

  it('switched off: the offer goes, an accepted copy stays', async () => {
    const p = await parents();
    await p.repo.setRecipeShared('rc-pizza', true);
    await p.repo.setRecipeShared('rc-waffles', true);
    await p.sync.syncNow();
    const sam = await samHere((await p.sync.inviteHousehold()).code);
    await sam.syncNow();
    const copy = await repo.acceptSharedRecipe('1', 'rc-pizza');
    expect(copy).toBeTruthy();
    expect(await repo.acceptSharedRecipe('1', 'rc-pizza')).toBe(copy); // twice: the same copy

    await p.repo.setRecipeShared('rc-pizza', false);
    await p.repo.setRecipeShared('rc-waffles', false);
    await p.sync.syncNow();
    await sam.syncNow();
    expect(await repo.familyRecipeList()).toEqual([]);
    expect(await repo.db.recipes.get(copy!)).toBeTruthy();
    renderAt('/shared/1/rc-waffles');
    expect(await screen.findByText('This recipe isn’t shared any more.')).toBeInTheDocument();
  });
});
