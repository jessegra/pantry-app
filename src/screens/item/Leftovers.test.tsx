// Owner requests (Oct 2026): items that never become leftovers, and clearing used-up leftovers.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../../app/App';
import { resetNagSession } from '../../app/nag';
import { repo } from '../../data/repo';
import { setTextSize } from '../../app/textSize';

beforeEach(async () => {
  localStorage.clear();
  resetNagSession();
  await Promise.all(repo.db.tables.map((t) => t.clear()));
  await repo.loadSampleData();
});

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('leftovers on or off', () => {
  it('unticking "Can be opened as a leftover" hides Open one, and it stays that way', async () => {
    const user = userEvent.setup();
    renderAt('/item/it-eggs');
    const box = await screen.findByRole('checkbox', { name: 'Can be opened as a leftover' });
    expect(box).toBeChecked();
    expect(screen.getByRole('button', { name: 'Open one' })).toBeInTheDocument();
    await user.click(box);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open one' })).toBeNull());
    expect((await repo.db.items.get('it-eggs'))!.noLeftovers).toBe(true);
    await user.click(screen.getByRole('checkbox', { name: 'Can be opened as a leftover' }));
    expect(await screen.findByRole('button', { name: 'Open one' })).toBeInTheDocument();
  });

  it('a leftover has no checkbox of its own', async () => {
    renderAt('/item/it-blackbeans-open');
    await screen.findByRole('heading', { level: 1, name: 'Black beans, opened' });
    expect(screen.queryByRole('checkbox', { name: 'Can be opened as a leftover' })).toBeNull();
  });
});

describe('removing a leftover', () => {
  it('from its own screen, back to the item it came from', async () => {
    const user = userEvent.setup();
    renderAt('/item/it-blackbeans-open');
    await user.click(await screen.findByRole('button', { name: 'Remove leftover' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Black beans' })).toBeInTheDocument();
    expect(await repo.db.items.get('it-blackbeans-open')).toBeUndefined();
    expect(screen.queryByText('Linked leftover')).toBeNull();
  });

  it('a used-up leftover shows a trash can in Inventory instead of its amount', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await screen.findByRole('slider', { name: 'Black beans, opened' });
    expect(screen.queryByRole('button', { name: 'Remove Black beans, opened' })).toBeNull();
    await repo.setAmount('it-blackbeans-open', 0);
    await user.click(await screen.findByRole('button', { name: 'Remove Black beans, opened' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('slider', { name: 'Black beans, opened' })).toBeNull());
    // Only leftovers: an ordinary item at 0 keeps its amount.
    await repo.setAmount('it-milk', 0);
    expect(await screen.findByText('0 gal')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Milk' })).toBeNull();
  });

  it('only leftovers can be removed this way', async () => {
    await expect(repo.deleteLeftover('it-milk')).rejects.toThrow('Only a leftover');
    await repo.deleteLeftover('it-blackbeans-open');
    expect(await repo.db.items.get('it-blackbeans')).toBeTruthy();
  });
});

describe('text size', () => {
  afterEach(() => setTextSize('standard'));

  it('is picked in Settings → More, applied at once, and remembered on this device', async () => {
    const user = userEvent.setup();
    renderAt('/settings/more');
    const group = await screen.findByRole('radiogroup', { name: 'Text size' });
    expect(within(group).getByRole('radio', { name: 'Standard' })).toBeChecked();
    await user.click(within(group).getByRole('radio', { name: 'Largest' }));
    expect(within(group).getByRole('radio', { name: 'Largest' })).toBeChecked();
    expect(document.documentElement.style.getPropertyValue('--text-scale')).toBe('1.3');
    expect(localStorage.getItem('pantry.textSize')).toBe('largest');
  });
});

describe('food or not', () => {
  it('a household item starts unticked; ticking or unticking is saved', async () => {
    const user = userEvent.setup();
    const { id } = await repo.createItem({ name: 'Shaving cream', locationId: 'loc-cab' });
    renderAt(`/item/${id}`);
    const box = await screen.findByRole('checkbox', { name: 'Food (used in recipes)' });
    expect(box).not.toBeChecked(); // guessed: Household
    await user.click(box);
    await waitFor(async () => expect((await repo.db.items.get(id))!.food).toBe(true));
    await user.click(screen.getByRole('checkbox', { name: 'Food (used in recipes)' }));
    await waitFor(async () => expect((await repo.db.items.get(id))!.food).toBe(false));
  });

  it('a non-food item isn’t offered when checking a recipe’s ingredients', async () => {
    const user = userEvent.setup();
    await repo.createItem({ name: 'Shaving cream', locationId: 'loc-cab' });
    await repo.updateItem('it-milk', { food: false }); // pretend: marked non-food
    renderAt('/recipes/new');
    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Cream sauce');
    await user.type(
      screen.getByRole('textbox', { name: 'Ingredients, one per line' }),
      '1 cup cream{Enter}2 cups milk',
    );
    await user.click(screen.getByRole('button', { name: 'Check ingredient matches' }));
    const options = within(screen.getAllByRole('combobox', { name: /Matches/ })[0])
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).not.toContain('Shaving cream');
    expect(options).not.toContain('Milk');
    expect(options).toContain('Eggs');
    expect(screen.queryByText(/Is this your/)).toBeNull(); // nothing non-food suggested
  });
});
