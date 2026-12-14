// An in-memory sync server with the same rules as server/api (newest change wins,
// repeats ignored, sequence numbers for pulling; people, invites and codes;
// households, each seeing only its own). For tests and local development. The
// contract tests run the same cases against this and the real PHP server.
import {
  SyncError,
  type Change,
  type Code,
  type Household,
  type ImportedRecipe,
  type NewHousehold,
  type Person,
  type PullResult,
  type ServerChange,
  type SignedIn,
  type SyncApi,
} from './api';
import type { Recipe } from '../../domain/types';
import { SYNCED_TABLES } from './hooks';

const DAY = 24 * 3600 * 1000;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const FIRST_HOUSEHOLD = '1';
const nameKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const codeKey = (s: string) => s.replace(/[^0-9a-z]/gi, '').toUpperCase();

interface User extends Person {
  password: string;
  householdId: string;
}
interface Device {
  userId: string;
  name: string;
  lastSeen: number;
}
interface Invite {
  kind: 'person' | 'household';
  name?: string;
  userId?: string;
  householdId?: string;
  createdBy: string;
  expiresAt: number;
}
interface HouseholdRow extends Household {
  familyId: string | null;
}

export class FakeSyncApi implements SyncApi {
  /** Keyed by household, table and id: each household's records are its own. */
  private records = new Map<string, ServerChange & { householdId: string }>();
  private seq = 0;
  private devices = new Map<string, Device>();
  private users: User[];
  private households: HouseholdRow[] = [{ id: FIRST_HOUSEHOLD, name: 'Home', familyId: '1' }];
  private invites = new Map<string, Invite>();
  private nextUserId = 2;
  private nextHouseholdId = 2;
  /** Flip to simulate losing the connection. */
  offline = false;
  /** Every call, for assertions. */
  readonly calls: string[] = [];

  constructor(
    password = 'test-household-password',
    private readonly now: () => number = Date.now,
  ) {
    // The first person, from the household password (like the server's config).
    this.users = [{ id: '1', name: 'Owner', password, householdId: FIRST_HOUSEHOLD }];
  }

  private guard(name: string, token?: string): (Device & { householdId: string }) | undefined {
    this.calls.push(name);
    if (this.offline) throw new SyncError('offline', 'Can’t reach the server');
    if (token === undefined) return undefined;
    const d = this.devices.get(token);
    const user = d && this.users.find((u) => u.id === d.userId);
    if (!d || !user) throw new SyncError('signed-out', 'Not signed in');
    return { ...d, householdId: user.householdId };
  }

  private household(id: string): Household {
    const h = this.households.find((x) => x.id === id)!;
    return { id: h.id, name: h.name };
  }

  private issue(user: User, device: string): SignedIn {
    const token = crypto.randomUUID().replace(/-/g, '').padEnd(64, '0');
    this.devices.set(token, { userId: user.id, name: device.trim() || 'Device', lastSeen: this.now() });
    const serverEmpty = ![...this.records.values()].some((r) => r.householdId === user.householdId && !r.deleted);
    return { token, serverEmpty, user: { id: user.id, name: user.name }, household: this.household(user.householdId) };
  }

  private person(id: string): User {
    const u = this.users.find((x) => x.id === id);
    if (!u) throw new SyncError('server', 'No such person');
    return u;
  }

  /** Someone in the caller's household; anyone else is "No such person". */
  private member(householdId: string, id: string): User {
    const u = this.users.find((x) => x.id === id && x.householdId === householdId);
    if (!u) throw new SyncError('server', 'No such person');
    return u;
  }

  private nameTaken(name: string, except?: string) {
    const k = nameKey(name);
    if (this.users.some((u) => u.id !== except && nameKey(u.name) === k)) return true;
    return [...this.invites.values()].some((i) => i.name && i.expiresAt > this.now() && nameKey(i.name) === k);
  }

  private cleanName(name: string | undefined, max = 60, what = 'A name') {
    const n = (name ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
    if (!n) throw new SyncError('server', `${what} is needed`);
    return n;
  }

  private storeCode(invite: Invite, name: string): Code {
    let raw = '';
    for (let i = 0; i < 8; i++) raw += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    if (invite.userId) for (const [k, i] of this.invites) if (i.userId === invite.userId) this.invites.delete(k);
    this.invites.set(raw, invite);
    return { name, code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: invite.expiresAt };
  }

  async login(name: string, password: string, device: string) {
    this.guard('login');
    const named = this.users.filter((u) => nameKey(u.name) === nameKey(name));
    // A name that matches no one: only the first household's passwords (older app versions).
    const candidates = named.length ? named : this.users.filter((u) => u.householdId === FIRST_HOUSEHOLD);
    const user = candidates.find((u) => u.password === password);
    if (!password || !user) throw new SyncError('wrong-password', 'Wrong name or password');
    return this.issue(user, device);
  }

  async join(code: string, password: string, device: string, start?: NewHousehold) {
    this.guard('join');
    if (password.length < 8) throw new SyncError('server', 'Choose a password of at least 8 characters');
    const key = codeKey(code);
    const invite = this.invites.get(key);
    if (!invite || invite.expiresAt <= this.now())
      throw new SyncError('wrong-code', 'That code isn’t right, or it has expired');
    if (invite.userId) {
      this.invites.delete(key);
      const user = this.person(invite.userId);
      user.password = password;
      // Like the server: only a code from someone else signs their other devices out.
      if (invite.createdBy !== user.id)
        for (const [t, d] of this.devices) if (d.userId === user.id) this.devices.delete(t);
      return this.issue(user, device);
    }
    if (invite.kind === 'household') {
      // Checked before the code is used up, like the server's transaction.
      const name = this.cleanName(start?.name, 60, 'Your name');
      if (this.nameTaken(name))
        throw new SyncError('server', `Someone is already called ${name}. Try adding an initial.`);
      const householdName = start?.household?.trim()
        ? this.cleanName(start.household, 80, 'A household name')
        : `${name}’s home`;
      this.invites.delete(key);
      const inviter = this.households.find((h) => h.id === this.person(invite.createdBy).householdId);
      const household: HouseholdRow = {
        id: String(this.nextHouseholdId++),
        name: householdName,
        familyId: inviter?.familyId ?? null,
      };
      this.households.push(household);
      const user: User = { id: String(this.nextUserId++), name, password, householdId: household.id };
      this.users.push(user);
      return this.issue(user, device);
    }
    this.invites.delete(key);
    let name = invite.name!;
    if (this.nameTaken(name)) name += ' 2';
    const user: User = { id: String(this.nextUserId++), name, password, householdId: invite.householdId! };
    this.users.push(user);
    return this.issue(user, device);
  }

  async checkCode(code: string) {
    this.guard('checkCode');
    const invite = this.invites.get(codeKey(code));
    if (!invite || invite.expiresAt <= this.now())
      throw new SyncError('wrong-code', 'That code isn’t right, or it has expired');
    if (invite.userId) return { kind: 'reset' as const, name: this.person(invite.userId).name };
    return invite.kind === 'household'
      ? { kind: 'household' as const }
      : { kind: 'person' as const, name: invite.name! };
  }

  async me(token: string) {
    const d = this.guard('me', token)!;
    const devices = [...this.devices.entries()]
      .map(([t, x]) => ({ ...x, id: t.slice(0, 16), current: t === token }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
    const { id, name } = this.person(d.userId);
    return {
      user: { id, name },
      household: this.household(d.householdId),
      people: this.users
        .filter((u) => u.householdId === d.householdId)
        .map((u) => ({
          id: u.id,
          name: u.name,
          devices: devices
            .filter((x) => x.userId === u.id)
            .map((x) => ({ id: x.id, name: x.name, lastSeen: x.lastSeen, current: x.current })),
        })),
    };
  }

  async invite(token: string, name: string) {
    const me = this.guard('invite', token)!;
    const n = this.cleanName(name);
    if (this.nameTaken(n)) throw new SyncError('server', `Someone is already called ${n}`);
    return this.storeCode(
      { kind: 'person', name: n, householdId: me.householdId, createdBy: me.userId, expiresAt: this.now() + DAY },
      n,
    );
  }

  async inviteHousehold(token: string) {
    const me = this.guard('inviteHousehold', token)!;
    return this.storeCode({ kind: 'household', createdBy: me.userId, expiresAt: this.now() + DAY }, 'a new household');
  }

  async familyRecipes(token: string) {
    const me = this.guard('familyRecipes', token)!;
    const family = this.households.find((h) => h.id === me.householdId)?.familyId;
    if (!family) return { recipes: [] };
    const inFamily = new Set(this.households.filter((h) => h.familyId === family).map((h) => h.id));
    const recipes = [...this.records.values()]
      .filter(
        (r) =>
          r.tbl === 'recipes' &&
          !r.deleted &&
          r.householdId !== me.householdId &&
          inFamily.has(r.householdId) &&
          (r.data as { shared?: unknown } | null)?.shared === true,
      )
      .map((r) => {
        // Like the server: no pantry links, no who-changed-what.
        const { createdBy: _c, updatedBy: _u, ...recipe } = structuredClone(r.data) as Record<string, unknown>;
        void _c;
        void _u;
        recipe.ingredients = ((recipe.ingredients as Array<Record<string, unknown>>) ?? []).map(
          ({ itemId: _i, substituteIds: _s, ...ing }) => {
            void _i;
            void _s;
            return ing;
          },
        );
        return { household: this.household(r.householdId), recipe: recipe as unknown as Recipe };
      });
    return { recipes };
  }

  async renameHousehold(token: string, name: string) {
    const me = this.guard('renameHousehold', token)!;
    const h = this.households.find((x) => x.id === me.householdId)!;
    h.name = this.cleanName(name, 80, 'A household name');
    return this.household(h.id);
  }

  async newCode(token: string, userId: string) {
    const me = this.guard('newCode', token)!;
    const user = this.member(me.householdId, userId);
    return this.storeCode(
      { kind: 'person', userId, householdId: me.householdId, createdBy: me.userId, expiresAt: this.now() + DAY },
      user.name,
    );
  }

  async rename(token: string, userId: string, name: string) {
    const me = this.guard('rename', token)!;
    const user = this.member(me.householdId, userId);
    const n = this.cleanName(name);
    if (this.nameTaken(n, userId)) throw new SyncError('server', `Someone is already called ${n}`);
    user.name = n;
    return { id: user.id, name: n };
  }

  async signOutPerson(token: string, userId: string) {
    const me = this.guard('signOutPerson', token)!;
    this.member(me.householdId, userId);
    for (const [t, d] of this.devices) if (d.userId === userId) this.devices.delete(t);
    for (const [k, i] of this.invites) if (i.userId === userId) this.invites.delete(k);
  }

  async removePerson(token: string, userId: string) {
    const me = this.guard('removePerson', token)!;
    this.member(me.householdId, userId);
    if (userId === me.userId) throw new SyncError('server', 'You can’t remove yourself. Someone else can.');
    for (const [t, d] of this.devices) if (d.userId === userId) this.devices.delete(t);
    for (const [k, i] of this.invites) if (i.userId === userId) this.invites.delete(k);
    this.users = this.users.filter((u) => u.id !== userId);
  }

  async removeDevice(token: string, deviceId: string) {
    const me = this.guard('removeDevice', token)!;
    const t = [...this.devices.entries()].find(
      ([k, d]) => k.slice(0, 16) === deviceId && this.person(d.userId).householdId === me.householdId,
    )?.[0];
    if (!t) throw new SyncError('server', 'No such device');
    this.devices.delete(t);
  }

  /** Pages the fake "web" knows: url -> recipe, or null for a page without one. */
  readonly pages = new Map<string, Omit<ImportedRecipe, 'sourceUrl'> | null>();

  async importRecipe(token: string, url: string) {
    this.guard('importRecipe', token);
    if (!/^https?:\/\//.test(url))
      throw new SyncError('server', 'That doesn’t look like a web address (it should start with https://).');
    const page = this.pages.get(url);
    if (page === undefined)
      throw new SyncError('server', 'Couldn’t read that page. Check the address, or try again later.');
    if (page === null)
      throw new SyncError(
        'server',
        'No recipe found on that page. Some sites don’t include one in a form that can be read; type it in instead.',
      );
    return { ...structuredClone(page), sourceUrl: url };
  }

  async push(token: string, changes: Change[]) {
    const me = this.guard('push', token)!;
    // Like the PHP server: an unknown table rejects the whole batch.
    if (changes.some((c) => !(SYNCED_TABLES as readonly string[]).includes(c.tbl)))
      throw new SyncError('server', 'Unknown table');
    let accepted = 0;
    for (const c of changes) {
      const key = `${me.householdId}/${c.tbl}/${c.id}`;
      const current = this.records.get(key);
      if (current && current.updatedAt >= c.updatedAt) continue;
      this.records.set(key, {
        ...c,
        data: c.deleted ? null : structuredClone(c.data),
        seq: ++this.seq,
        householdId: me.householdId,
      });
      accepted++;
    }
    return { accepted, ignored: changes.length - accepted };
  }

  async pull(token: string, since: number, limit = 1000): Promise<PullResult> {
    const me = this.guard('pull', token)!;
    const after = [...this.records.values()]
      .filter((r) => r.householdId === me.householdId && r.seq > since)
      .sort((a, b) => a.seq - b.seq);
    const changes = after.slice(0, limit).map(({ householdId: _h, ...r }) => {
      void _h;
      return structuredClone(r);
    });
    return { changes, cursor: changes.at(-1)?.seq ?? since, more: after.length > limit };
  }

  async logout(token: string) {
    this.guard('logout', token);
    this.devices.delete(token);
  }

  /** Every device of everyone in the caller's household. */
  async logoutAll(token: string) {
    const me = this.guard('logoutAll', token)!;
    for (const [t, d] of this.devices) if (this.person(d.userId).householdId === me.householdId) this.devices.delete(t);
  }

  /** Test helper: what the server holds for a record (the first household's, unless told). */
  get(tbl: string, id: string, householdId = FIRST_HOUSEHOLD) {
    return this.records.get(`${householdId}/${tbl}/${id}`);
  }
}
