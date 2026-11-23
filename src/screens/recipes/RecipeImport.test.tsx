// New recipe → From a web page: the server reads it, the form fills, nothing is saved until Save.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../../app/App';
import { resetNagSession } from '../../app/nag';
import { repo } from '../../data/repo';
import { getSync, setSync } from '../../data/sync';
import { SyncEngine } from '../../data/sync/engine';
import { FakeSyncApi } from '../../data/sync/fakeApi';

const PASSWORD = 'test-household-password';
const URL_ = 'https://example.com/recipes/pancakes';
let server: FakeSyncApi;

afterEach(() => getSync().idle());

beforeEach(async () => {
  localStorage.clear();
  resetNagSession();
  await Promise.all(repo.db.tables.map((t) => t.clear()));
  await repo.loadSampleData();
  server = new FakeSyncApi(PASSWORD);
  server.pages.set(URL_, {
    name: 'Fluffy Pancakes',
    ingredients: ['2 cups flour', '2 eggs', '1 cup coconut milk'],
    steps: 'Whisk.\nCook.',
    servings: 4,
  });
  server.pages.set('https://example.com/blog', null);
  const engine = new SyncEngine(repo.db, server);
  setSync(engine);
  await engine.load();
});

async function signedIn() {
  await getSync().signIn('Owner', PASSWORD, 'Phone');
  await getSync().startWithThisDevice();
}

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('recipe from a web page', () => {
  it('fills the form from the page; saving goes through the usual ingredient check', async () => {
    const user = userEvent.setup();
    await signedIn();
    renderAt('/recipes/new');
    await user.type(await screen.findByRole('textbox', { name: 'From a web page (optional)' }), URL_);
    await user.click(screen.getByRole('button', { name: 'Get recipe' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Read “Fluffy Pancakes”: 3 ingredients.');
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Fluffy Pancakes');
    expect(screen.getByRole('textbox', { name: 'Ingredients, one per line' })).toHaveValue(
      '2 cups flour\n2 eggs\n1 cup coconut milk',
    );
    expect(screen.getByRole('textbox', { name: 'Serves (optional)' })).toHaveValue('4');
    expect(await repo.db.recipes.count()).toBe(5); // nothing saved yet

    await user.click(screen.getByRole('button', { name: 'Save recipe' }));
    // Coconut milk isn't sure: the check asks first.
    expect(await screen.findByRole('heading', { level: 1, name: 'Check ingredients' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save recipe' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Fluffy Pancakes' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'From example.com' })).toHaveAttribute('href', URL_);
    const saved = (await repo.db.recipes.toArray()).find((r) => r.name === 'Fluffy Pancakes')!;
    expect(saved).toMatchObject({ servings: 4, steps: 'Whisk.\nCook.', sourceUrl: URL_ });
  });

  it('says so when a page has no recipe', async () => {
    const user = userEvent.setup();
    await signedIn();
    renderAt('/recipes/new');
    await user.type(
      await screen.findByRole('textbox', { name: 'From a web page (optional)' }),
      'https://example.com/blog',
    );
    await user.click(screen.getByRole('button', { name: 'Get recipe' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No recipe found on that page.');
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('');
  });

  it('explains it needs sync when this device isn’t connected', async () => {
    renderAt('/recipes/new');
    expect(await screen.findByText(/Reading web pages goes through your sync server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Get recipe' })).toBeNull();
  });

  it('an imported recipe only links to a real web address', async () => {
    await repo.saveRecipe({ name: 'Odd', tags: [], ingredients: [], sourceUrl: 'javascript:alert(1)' });
    const id = (await repo.db.recipes.toArray()).find((r) => r.name === 'Odd')!.id;
    renderAt(`/recipe/${id}`);
    await screen.findByRole('heading', { level: 1, name: 'Odd' });
    expect(within(screen.getByRole('main')).queryByRole('link', { name: /^From/ })).toBeNull();
  });
});
