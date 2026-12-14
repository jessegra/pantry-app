import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../../app/App';
import { resetNagSession } from '../../app/nag';
import { repo } from '../../data/repo';
import { sheetClosed } from '../../test/helpers';

beforeEach(async () => {
  localStorage.clear();
  resetNagSession();
  await Promise.all(repo.db.tables.map((t) => t.clear()));
  await repo.loadSampleData();
});

const start = async () => {
  render(
    <MemoryRouter initialEntries={['/shopped']}>
      <App />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Chicken thighs' });
};

const confirm = () => userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
const skip = () => userEvent.click(screen.getByRole('button', { name: 'Skip' }));
const nextCard = (name: string) => screen.findByRole('heading', { level: 1, name });

describe('just shopped', () => {
  it('walks the list one item at a time, prefilled from the list', async () => {
    await start();
    expect(screen.getByText('1 of 5')).toBeInTheDocument();
    expect(screen.getByText('Costco')).toBeInTheDocument();
    expect(screen.getByText('List asked for 3 lb')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('3lb');
    // The pantry loads a moment after the trip card ("Not tracked" until then).
    expect(await screen.findByText('On hand after: 4 lb')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'One more' }));
    expect(screen.getByText('On hand after: 5 lb')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'One fewer' }));
    await confirm();
    await nextCard('Lemons');
    expect(screen.getByText('2 of 5')).toBeInTheDocument();
    expect(screen.getByText('Not tracked in inventory')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Items logged' })).toHaveAttribute('aria-valuenow', '1');
  });

  it('logs the mockup trip and shows the completion summary', async () => {
    await start();
    await confirm(); // Chicken thighs +3 lb
    await nextCard('Lemons');
    await confirm(); // +4
    await nextCard('Coffee beans');
    await confirm(); // +2 bags
    await nextCard('Tortillas');
    await confirm(); // +1 pack
    await nextCard('Dish soap');
    await skip();
    expect(await screen.findByRole('heading', { name: "That's the whole list." })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));

    expect(await screen.findByRole('heading', { name: 'Trip logged' })).toBeInTheDocument();
    expect(screen.getByText("4 items added to what's on hand. 1 skipped and still on the list.")).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual([
      'Chicken thighs+3 lbnow 4 lb',
      'Lemons+4untracked',
      'Coffee beans+2 bagsnow 2½ bags',
      'Tortillas+1 packuntracked',
      'Dish soapSkipped',
    ]);
    const putAway = await screen.findByRole('region', { name: 'Bought, not in your pantry yet' });
    expect(
      within(putAway)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Lemonsbought 4Add', 'Tortillasbought 1 packAdd']);

    // Logged entries are cleared; the skipped one stays, unchecked.
    const left = await repo.db.listEntries.toArray();
    expect(left.map((e) => [e.name, e.checked])).toEqual([['Dish soap', false]]);
    expect((await repo.db.items.get('it-chicken'))!.amount).toBe(4);
  });

  it('a double-tap on Confirm logs the purchase once', async () => {
    await start();
    const confirmButton = screen.getByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmButton); // two raw clicks, no re-render in between
    fireEvent.click(confirmButton);
    await nextCard('Lemons');
    expect((await repo.db.items.get('it-chicken'))!.amount).toBe(4); // 1 + 3, not 1 + 3 + 3
    expect(screen.getByText('2 of 5')).toBeInTheDocument();
  });

  it('skipping an already-checked entry keeps it on the list, unchecked', async () => {
    await start();
    await skip();
    await nextCard('Lemons');
    await skip();
    await nextCard('Coffee beans');
    expect(await repo.db.listEntries.get('le-lemons')).toMatchObject({ checked: false });
  });

  it('continues through the house, then finishes', async () => {
    await start();
    await confirm(); // chicken
    for (const name of ['Lemons', 'Coffee beans', 'Tortillas', 'Dish soap']) {
      await nextCard(name);
      await skip();
    }
    await userEvent.click(await screen.findByRole('button', { name: 'Continue through the house' }));
    expect(await nextCard('Milk')).toBeInTheDocument();
    expect(screen.getByText('Around the house')).toBeInTheDocument();
    expect(screen.getByText('Have now')).toBeInTheDocument();
    expect(screen.getByText('1 of 9')).toBeInTheDocument(); // set-up items minus chicken
    await userEvent.click(screen.getByRole('button', { name: 'One more' }));
    await confirm();
    await nextCard('Eggs');
    await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(await screen.findByRole('heading', { name: 'Trip logged' })).toBeInTheDocument();
    expect(screen.getByText(/Updated 1 amount around the house/)).toBeInTheDocument();
    expect((await repo.db.items.get('it-milk'))!.amount).toBe(2);
  });

  it('keeps untracked purchases to put away until each is added or dismissed', async () => {
    const user = userEvent.setup();
    await start();
    await confirm(); // Chicken thighs (in the pantry)
    await nextCard('Lemons');
    await confirm();
    await nextCard('Coffee beans');
    await skip();
    await nextCard('Tortillas');
    await confirm();
    await nextCard('Dish soap');
    await confirm();
    await user.click(await screen.findByRole('button', { name: 'Finish' }));
    await screen.findByRole('region', { name: 'Bought, not in your pantry yet' });
    const putAway = () => screen.getByRole('region', { name: 'Bought, not in your pantry yet' });
    const names = () =>
      within(putAway())
        .getAllByRole('listitem')
        .map((li) => li.firstChild!.firstChild!.textContent);
    expect(names()).toEqual(['Lemons', 'Tortillas', 'Dish soap']);

    // Adding one keeps the others.
    await user.click(within(putAway()).getByRole('button', { name: 'Add Lemons to the pantry' }));
    const sheet = screen.getByRole('dialog', { name: 'New item' });
    expect(within(sheet).getByRole('textbox', { name: 'Name' })).toHaveValue('Lemons');
    await user.click(within(sheet).getByRole('button', { name: 'Add & done' }));
    await sheetClosed();
    await waitFor(() => expect(names()).toEqual(['Tortillas', 'Dish soap']));
    expect((await repo.db.items.toArray()).find((i) => i.name === 'Lemons')).toMatchObject({ category: 'produce' });

    // Dismissed ones go too.
    await user.click(within(putAway()).getByRole('button', { name: 'Dismiss Dish soap' }));
    await waitFor(() => expect(names()).toEqual(['Tortillas']));

    // Leaving doesn't lose it: it's waiting at the top of Inventory.
    await user.click(screen.getByRole('link', { name: 'Back to inventory' }));
    expect(await screen.findByRole('region', { name: 'Bought, not in your pantry yet' })).toHaveTextContent(
      'Tortillas',
    );
    await user.click(screen.getByRole('button', { name: 'Add Tortillas to the pantry' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'New item' })).getByRole('button', { name: 'Add & done' }),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bought, not in your pantry yet' })).toBeNull());
  });

  it('"Add another" moves on to the next one waiting', async () => {
    const user = userEvent.setup();
    await repo.queuePutAway([
      { name: 'Saffron', quantity: 1 },
      { name: 'Paper towels', quantity: 2, unit: 'pack' },
    ]);
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: 'Add Saffron to the pantry' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'New item' })).getByRole('button', { name: 'Add another' }),
    );
    expect(await screen.findByDisplayValue('Paper towels')).toBeInTheDocument();
  });

  it('an empty list goes straight to the end choice', async () => {
    await Promise.all([repo.db.listEntries.clear()]);
    render(
      <MemoryRouter initialEntries={['/shopped']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'The list is empty.' })).toBeInTheDocument();
  });
});
