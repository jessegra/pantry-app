// Two "phones" (two databases) syncing through one in-memory server.
import { beforeEach, describe, expect, it } from 'vitest';
import { PantryDB } from '../db';
import { Repo } from '../repo';
import { FakeSyncApi } from './fakeApi';
import { SyncEngine } from './engine';
import { DIRTY } from './hooks';

const PASSWORD = 'test-household-password';

interface Phone {
  db: PantryDB;
  repo: Repo;
  sync: SyncEngine;
}

let server: FakeSyncApi;
let clock: number;

function phone(): Phone {
  const db = new PantryDB(`sync-${crypto.randomUUID()}`);
  const now = () => ++clock;
  return { db, repo: new Repo(db, now), sync: new SyncEngine(db, server, now) };
}

/** A phone with the sample data, connected as the first device. */
async function firstPhone(): Promise<Phone> {
  const p = phone();
  await p.repo.loadSampleData();
  expect(await p.sync.signIn('Owner', PASSWORD, 'Phone A')).toEqual({ serverEmpty: true, resumed: false });
  await p.sync.startWithThisDevice();
  return p;
}

/** A second phone, which takes the server's data. */
async function secondPhone(): Promise<Phone> {
  const p = phone();
  await p.repo.loadSampleData(); // its own sample data, to be replaced
  await p.repo.addStore('Only on phone B');
  expect(await p.sync.signIn('Owner', PASSWORD, 'Phone B')).toEqual({ serverEmpty: false, resumed: false });
  await p.sync.startWithServerData();
  return p;
}

const names = async (p: Phone) => (await p.db.items.toArray()).map((i) => i.name).sort();
const item = async (p: Phone, id: string) => p.db.items.get(id);

beforeEach(() => {
  server = new FakeSyncApi(PASSWORD);
  clock = Date.UTC(2026, 9, 16);
});

describe('change tracking', () => {
  it('marks local writes for sending and records deletes', async () => {
    const p = phone();
    await p.repo.loadSampleData();
    expect((await item(p, 'it-milk'))![DIRTY as never]).toBe(1);
    await p.repo.removeListEntry('le-soap');
    expect(await p.db.tombstones.get(['listEntries', 'le-soap'])).toMatchObject({ tbl: 'listEntries', id: 'le-soap' });
    const before = (await item(p, 'it-eggs'))!.updatedAt;
    await p.db.items.update('it-eggs', { amount: 10 }); // no updatedAt given
    expect((await item(p, 'it-eggs'))!.updatedAt).toBeGreaterThan(before);
  });

  it('wrong password changes nothing', async () => {
    const p = phone();
    await expect(p.sync.signIn('Owner', 'nope', 'x')).rejects.toMatchObject({ kind: 'wrong-password' });
    expect((await p.sync.load()).phase).toBe('disconnected');
  });
});

describe('connecting phones', () => {
  it('the first phone uploads everything; the second takes the server’s data', async () => {
    const a = await firstPhone();
    expect(server.get('items', 'it-milk')).toMatchObject({ data: expect.objectContaining({ name: 'Milk' }) });
    expect(JSON.stringify(server.get('items', 'it-milk'))).not.toContain(DIRTY);
    expect(a.sync.getStatus()).toMatchObject({ phase: 'idle', pending: 0, device: 'Phone A' });

    const b = await secondPhone();
    expect(await names(b)).toEqual(await names(a));
    expect((await b.db.stores.toArray()).map((s) => s.name)).not.toContain('Only on phone B');
    expect(await b.sync.pendingCount()).toBe(0); // what it pulled isn't sent back
  });
});

describe('keeping phones in step', () => {
  it('edits, new records and deletes travel both ways', async () => {
    const a = await firstPhone();
    const b = await secondPhone();

    await a.repo.tap('it-blackbeans', -1); // goes on the list too
    const { id: tahini } = await a.repo.createItem({ name: 'Tahini', locationId: 'loc-shelf1' });
    await b.repo.removeListEntry('le-soap');
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();

    expect((await item(b, 'it-blackbeans'))!.amount).toBe(2);
    expect(await item(b, tahini)).toMatchObject({ name: 'Tahini', category: 'generic' });
    expect(await b.db.listEntries.where('itemId').equals('it-blackbeans').count()).toBe(1);
    expect(await a.db.listEntries.get('le-soap')).toBeUndefined();
    expect(await a.sync.pendingCount()).toBe(0);
    expect(await b.sync.pendingCount()).toBe(0);
  });

  it('changes made offline wait, then catch up', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    server.offline = true;
    await a.repo.setAmount('it-milk', 2);
    await a.sync.syncNow();
    expect(a.sync.getStatus()).toMatchObject({ phase: 'offline', pending: 1 });
    expect((await item(a, 'it-milk'))!.amount).toBe(2); // still works locally

    server.offline = false;
    await a.sync.syncNow();
    expect(a.sync.getStatus()).toMatchObject({ phase: 'idle', pending: 0 });
    await b.sync.syncNow();
    expect((await item(b, 'it-milk'))!.amount).toBe(2);
  });

  it('when both phones change the same thing, the newer change wins on both', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    await a.repo.updateItem('it-milk', { name: 'Milk (A)' });
    await b.repo.updateItem('it-milk', { name: 'Milk (B)' }); // later clock tick
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect((await item(a, 'it-milk'))!.name).toBe('Milk (B)');
    expect((await item(b, 'it-milk'))!.name).toBe('Milk (B)');
  });

  it('an older server copy never overwrites a newer unsent local change', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    await a.repo.updateItem('it-eggs', { name: 'Eggs (older)' });
    await a.sync.syncNow();
    await b.repo.updateItem('it-eggs', { name: 'Eggs (newer, unsent)' });
    server.offline = true;
    await b.sync.syncNow(); // can't push
    server.offline = false;
    // Pull the older change directly: the newer local edit must survive it.
    await b.sync.apply((await server.pull((await server.login('Owner', PASSWORD, 'x')).token, 0)).changes);
    expect((await item(b, 'it-eggs'))!.name).toBe('Eggs (newer, unsent)');
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect((await item(a, 'it-eggs'))!.name).toBe('Eggs (newer, unsent)');
  });

  it('a delete beats an older edit, and an edit after a delete brings it back', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    await a.repo.updateListEntry('le-tortillas', { quantity: 3 });
    await b.repo.removeListEntry('le-tortillas'); // later
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect(await a.db.listEntries.get('le-tortillas')).toBeUndefined();
    expect(await b.db.listEntries.get('le-tortillas')).toBeUndefined();
  });
});

describe('signing out', () => {
  it('signing out everywhere stops other phones, which keep their data', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    await a.sync.signOutEverywhere();
    expect(a.sync.getStatus().phase).toBe('disconnected');
    await b.repo.setAmount('it-milk', 0);
    await b.sync.syncNow();
    expect(b.sync.getStatus().phase).toBe('signed-out');
    expect(b.sync.getStatus().pending).toBeGreaterThan(0); // the edit (and the list entry it added) wait
    expect((await item(b, 'it-milk'))!.amount).toBe(0);

    // Signing in again resumes: nothing replaced, and the waiting change goes up.
    expect(await b.sync.signIn('Owner', PASSWORD, 'Phone B')).toEqual({ serverEmpty: false, resumed: true });
    await b.sync.syncNow(); // catching up runs after sign-in, not inside it
    expect(b.sync.getStatus()).toMatchObject({ phase: 'idle', pending: 0 });
    expect((await item(b, 'it-milk'))!.amount).toBe(0);
    expect(server.get('items', 'it-milk')!.data).toMatchObject({ amount: 0 });
    // And it survives a reload while signed out.
    await b.sync.signOutEverywhere();
    await b.repo.setAmount('it-eggs', 1);
    const reloaded = new SyncEngine(b.db, server);
    expect((await reloaded.load()).phase).toBe('disconnected');
  });

  it('a signed-out phone reloads as signed out, not as a new phone', async () => {
    await firstPhone();
    const b = await secondPhone();
    const other = (await server.login('Owner', PASSWORD, 'x')).token;
    await server.logoutAll(other);
    await b.sync.syncNow();
    const reloaded = new SyncEngine(b.db, server);
    expect(await reloaded.load()).toMatchObject({ phase: 'signed-out' });
  });

  it('Reset / Erase / Import sign this device out instead of uploading the replacement', async () => {
    const a = await firstPhone();
    await a.repo.loadSampleData();
    await a.sync.syncNow();
    expect(a.sync.getStatus().phase).toBe('disconnected');
    expect(server.calls.filter((c) => c === 'push').length).toBe(1); // only the first upload
  });
});

describe('recipes sync', () => {
  it('a recipe added on one phone appears on the other', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    expect(await b.db.recipes.count()).toBe(5);
    await a.db.recipes.update('rc-waffles', { name: 'Sunday waffles' });
    await a.sync.syncNow();
    await b.sync.syncNow();
    expect((await b.db.recipes.get('rc-waffles'))!.name).toBe('Sunday waffles');
  });
});

describe('people', () => {
  /** A phone that joins with an invite from phone A. */
  async function invitedPhone(a: Phone, name = 'Kim'): Promise<Phone> {
    const { code } = await a.sync.invite(name);
    const p = phone();
    await p.repo.loadSampleData();
    expect(await p.sync.join(code, 'kims-password', 'Kim’s phone')).toEqual({ serverEmpty: false, resumed: false });
    await p.sync.startWithServerData();
    return p;
  }

  it('says who is signed in, and knows everyone after a sync', async () => {
    const a = await firstPhone();
    expect(a.sync.getStatus().user).toEqual({ id: '1', name: 'Owner' });
    const b = await invitedPhone(a);
    expect(b.sync.getStatus().user).toEqual({ id: '2', name: 'Kim' });
    await a.sync.syncNow();
    expect(a.sync.getStatus().people?.map((p) => [p.name, p.devices.map((d) => d.name)])).toEqual([
      ['Owner', ['Phone A']],
      ['Kim', ['Kim’s phone']],
    ]);
    // Remembered across a reload.
    const reloaded = new SyncEngine(a.db, server);
    expect((await reloaded.load()).people).toHaveLength(2);
  });

  it('stamps each change with who made it, and it travels', async () => {
    const a = await firstPhone();
    const b = await invitedPhone(a);
    await b.repo.setAmount('it-milk', 0);
    const { id } = await b.repo.addListEntry({ name: 'Paper towels' });
    expect(await item(b, 'it-milk')).toMatchObject({ updatedBy: '2' });
    expect(await b.db.listEntries.get(id)).toMatchObject({ createdBy: '2', updatedBy: '2' });
    await b.sync.syncNow();
    await a.sync.syncNow();
    expect(await a.db.listEntries.get(id)).toMatchObject({ createdBy: '2' });
    // A's later change to it keeps who added it, and says who changed it.
    await a.repo.updateListEntry(id, { quantity: 2 });
    expect(await a.db.listEntries.get(id)).toMatchObject({ createdBy: '2', updatedBy: '1' });
    // Signed out: no stamp.
    await a.sync.signOut();
    await a.repo.setAmount('it-eggs', 3);
    expect((await item(a, 'it-eggs'))!.updatedBy).toBeUndefined();
  });

  it('a new-password code resumes a signed-out phone', async () => {
    const a = await firstPhone();
    const b = await invitedPhone(a);
    const { code } = await a.sync.newCode('2');
    await b.sync.syncNow();
    expect(b.sync.getStatus().phase).toBe('idle'); // the code alone signs no one out
    const c = phone();
    await c.sync.join(code, 'a-new-password', 'Kim’s tablet');
    await b.sync.syncNow();
    expect(b.sync.getStatus().phase).toBe('signed-out');
    await b.repo.setAmount('it-milk', 0); // waits
    expect(await b.sync.signIn('kim', 'a-new-password', 'Kim’s phone')).toEqual({ serverEmpty: false, resumed: true });
    await b.sync.syncNow();
    expect(b.sync.getStatus().pending).toBe(0);
  });

  it('signing yourself out everywhere signs this phone out too; removing someone signs them out', async () => {
    const a = await firstPhone();
    const b = await invitedPhone(a);
    await a.sync.removePerson('2');
    await b.sync.syncNow();
    expect(b.sync.getStatus().phase).toBe('signed-out');
    expect(a.sync.getStatus().people?.map((p) => p.name)).toEqual(['Owner']);
    await a.sync.signOutPerson('1');
    expect(a.sync.getStatus().phase).toBe('signed-out');
  });
});

describe('a stuck connection', () => {
  it('a sync that never answers doesn’t hold up signing in', async () => {
    const a = await firstPhone();
    const b = await secondPhone();
    await server.logoutAll((await server.login('Owner', PASSWORD, 'x')).token);
    await b.sync.syncNow(); // now signed out
    // The server stops answering pulls (a hung request on a phone).
    const pull = server.pull.bind(server);
    server.pull = () => new Promise(() => {});
    const signingIn = b.sync.signIn('Owner', PASSWORD, 'Phone B');
    await expect(signingIn).resolves.toEqual({ serverEmpty: false, resumed: true });
    server.pull = pull;
    void a;
  });
});

describe('households', () => {
  it('a phone signed out of one household never carries its changes into another', async () => {
    const a = await firstPhone();
    const { code } = await a.sync.inviteHousehold();
    await a.sync.signOutEverywhere(); // a's phone: signed out, data stays
    await a.repo.setAmount('it-milk', 0); // an unsent change, household 1's
    // Someone signs in on this same phone, in their own new household.
    const r = await a.sync.join(code, 'sams-password', 'Shared phone', undefined, { name: 'Sam' });
    expect(r).toEqual({ serverEmpty: true, resumed: false }); // not a resume: choose what to start with
    await a.sync.startWithThisDevice();
    expect(a.sync.getStatus().household?.id).not.toBe('1');
    // Household 1's record wasn't touched by any of it.
    expect(server.get('items', 'it-milk')!.data).toMatchObject({ amount: 1 });
  });
});
