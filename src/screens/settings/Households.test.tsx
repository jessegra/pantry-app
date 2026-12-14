// Households, step 2 (docs/FAMILY_PLAN.md): naming yours, inviting another, and
// starting your own from a code. Against the fake server.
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
import { sheetClosed } from '../../test/helpers';

const PASSWORD = 'test-household-password';
let server: FakeSyncApi;
let engine: SyncEngine;

afterEach(() => getSync().idle());

beforeEach(async () => {
  localStorage.clear();
  resetNagSession();
  await Promise.all(repo.db.tables.map((t) => t.clear()));
  await repo.loadSampleData();
  server = new FakeSyncApi(PASSWORD);
  engine = new SyncEngine(repo.db, server);
  setSync(engine);
  await engine.load();
});

const renderMore = async () => {
  render(
    <MemoryRouter initialEntries={['/settings/more']}>
      <App />
    </MemoryRouter>,
  );
  return screen.findByRole('region', { name: 'Sync' });
};

/** The first household, signed in on another phone, with its own pantry uploaded. */
async function parentsPhone() {
  const db = new PantryDB(`parent-${crypto.randomUUID()}`);
  await new Repo(db).loadSampleData();
  const sync = new SyncEngine(db, server);
  await sync.signIn('Owner', PASSWORD, 'Parent phone');
  await sync.startWithThisDevice();
  return sync;
}

describe('your household', () => {
  it('shows its name, which anyone in it can change', async () => {
    const user = userEvent.setup();
    await engine.signIn('Owner', PASSWORD, 'Phone');
    await engine.startWithThisDevice();
    const region = await renderMore();
    expect(within(region).getByText('Household')).toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'Rename household Home' }));
    const sheet = screen.getByRole('dialog', { name: 'Rename your household' });
    await user.clear(within(sheet).getByRole('textbox', { name: 'Household name' }));
    await user.type(within(sheet).getByRole('textbox', { name: 'Household name' }), 'The Smiths');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await within(region).findByRole('button', { name: 'Rename household The Smiths' })).toBeInTheDocument();
  });

  it('invites a household with a one-time code that says what to do', async () => {
    const user = userEvent.setup();
    await engine.signIn('Owner', PASSWORD, 'Phone');
    await engine.startWithThisDevice();
    const region = await renderMore();
    await user.click(within(region).getByRole('button', { name: 'Invite a household' }));
    const sheet = await screen.findByRole('dialog', { name: 'Code for a new household' });
    const code = within(sheet).getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent!;
    expect(sheet).toHaveTextContent('a name for your household');
    expect(await server.checkCode(code)).toEqual({ kind: 'household' });
  });
});

describe('starting your own household', () => {
  it('from a code: your name, your household, your own pantry', async () => {
    const user = userEvent.setup();
    const parent = await parentsPhone();
    const { code } = await parent.inviteHousehold();
    await repo.setAmount('it-milk', 0); // this phone's own pantry, different from the parent's

    const region = await renderMore();
    await user.click(within(region).getByRole('button', { name: 'I have a code' }));
    await user.type(within(region).getByRole('textbox', { name: 'Invite or sign-in code' }), code);
    await user.click(within(region).getByRole('button', { name: 'Next' }));
    expect(await within(region).findByText(/This code starts your own household/)).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Start my household' })).toBeDisabled();
    await user.type(within(region).getByRole('textbox', { name: 'Your name' }), 'Sam');
    expect(within(region).getByRole('textbox', { name: 'Name for your household' })).toHaveAttribute(
      'placeholder',
      'Sam’s home',
    );
    await user.type(within(region).getByRole('textbox', { name: 'Name for your household' }), 'Sam’s apartment');
    await user.type(within(region).getByLabelText('Choose a password'), 'sams-password');
    await user.click(within(region).getByRole('button', { name: 'Start my household' }));

    const start = await screen.findByRole('dialog', { name: 'Start your pantry' });
    expect(start).toHaveTextContent('Your household starts with what’s on this phone.');
    await user.click(within(start).getByRole('button', { name: 'Start' }));
    await sheetClosed();
    expect(await within(region).findByText(/signed in as Sam$/)).toBeInTheDocument();
    expect(await within(region).findByRole('button', { name: 'Rename household Sam’s apartment' })).toBeInTheDocument();
    // Only Sam in Sam's household: the parent's people aren't listed.
    expect(within(region).getByRole('button', { name: 'Sam (you), manage' })).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: /^Owner/ })).toBeNull();

    // Two pantries on the server, each its own.
    await getSync().idle();
    const samHousehold = getSync().getStatus().household!.id;
    expect(server.get('items', 'it-milk', samHousehold)!.data).toMatchObject({ amount: 0 });
    expect(server.get('items', 'it-milk')!.data).toMatchObject({ amount: 1 }); // the parent's, untouched
    await parent.syncNow();
    expect(parent.getStatus().people!.map((p) => p.name)).toEqual(['Owner']);
  });

  it('a name already used keeps the code, so another can be tried', async () => {
    const user = userEvent.setup();
    const parent = await parentsPhone();
    const { code } = await parent.inviteHousehold();
    const region = await renderMore();
    await user.click(within(region).getByRole('button', { name: 'I have a code' }));
    await user.type(within(region).getByRole('textbox', { name: 'Invite or sign-in code' }), code);
    await user.click(within(region).getByRole('button', { name: 'Next' }));
    await user.type(await within(region).findByRole('textbox', { name: 'Your name' }), 'Owner');
    await user.type(within(region).getByLabelText('Choose a password'), 'sams-password');
    await user.click(within(region).getByRole('button', { name: 'Start my household' }));
    expect(await within(region).findByRole('alert')).toHaveTextContent('Someone is already called Owner.');
    await user.clear(within(region).getByRole('textbox', { name: 'Your name' }));
    await user.type(within(region).getByRole('textbox', { name: 'Your name' }), 'Sam');
    await user.click(within(region).getByRole('button', { name: 'Start my household' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Start your pantry' })).toBeInTheDocument());
  });
});
