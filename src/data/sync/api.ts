// The sync server's API (server/api/index.php), and its errors.
import type { FamilyRecipe } from '../../domain/recipeShare';
import type { SyncedTable } from './hooks';

export interface Change {
  tbl: SyncedTable;
  id: string;
  /** The record (without local fields), or null for a delete. */
  data: Record<string, unknown> | null;
  deleted: boolean;
  updatedAt: number;
}

export interface ServerChange extends Change {
  seq: number;
}

export interface PullResult {
  changes: ServerChange[];
  /** Pass back as `since` next time. */
  cursor: number;
  more: boolean;
}

/** Someone who can sign in (docs/USERS_PLAN.md). Ids are the server's, as strings. */
export interface Person {
  id: string;
  name: string;
}

export interface Device {
  /** A short handle for removing it. */
  id: string;
  name: string;
  lastSeen: number;
  /** The device asking. */
  current: boolean;
}

export interface PersonWithDevices extends Person {
  devices: Device[];
}

/** A home with its own pantry (docs/FAMILY_PLAN.md). */
export interface Household {
  id: string;
  name: string;
}

export interface SignedIn {
  token: string;
  /** This person's household has nothing on the server yet. */
  serverEmpty: boolean;
  user: Person;
  household: Household;
}

/** Joining with a household code: you, and what your new household is called. */
export interface NewHousehold {
  name: string;
  household?: string;
}

/** A one-time code: to join (someone new), or to set a new password. Shown as ABCD-EFGH. */
export interface Code {
  name: string;
  code: string;
  expiresAt: number;
}

/** A recipe read from a web page by the server (not saved: the editor shows it first). */
export interface ImportedRecipe {
  name: string;
  ingredients: string[];
  steps: string;
  servings?: number;
  sourceUrl: string;
}

/** What a code is for: someone joining (named), a new password (for whom), or a new household. */
export type CodeKind = { kind: 'person'; name: string } | { kind: 'reset'; name: string } | { kind: 'household' };

export interface SyncApi {
  /** A name that matches no one falls back to the password alone. */
  login(name: string, password: string, device: string): Promise<SignedIn>;
  /**
   * Uses an invite or new-password code, setting this person's password. A code that
   * starts a new household also needs `start`: your name, and the household's.
   */
  join(code: string, password: string, device: string, start?: NewHousehold): Promise<SignedIn>;
  /** What a code is for, without using it. */
  checkCode(code: string): Promise<CodeKind>;
  me(token: string): Promise<{ user: Person; household: Household; people: PersonWithDevices[] }>;
  /** A one-time code for someone to start their own household in this family. */
  inviteHousehold(token: string): Promise<Code>;
  /** Recipes the other households in the family share. */
  familyRecipes(token: string): Promise<{ recipes: FamilyRecipe[] }>;
  renameHousehold(token: string, name: string): Promise<Household>;
  invite(token: string, name: string): Promise<Code>;
  newCode(token: string, userId: string): Promise<Code>;
  rename(token: string, userId: string, name: string): Promise<Person>;
  /** Every device of one person. */
  signOutPerson(token: string, userId: string): Promise<void>;
  /** Someone else, never yourself. */
  removePerson(token: string, userId: string): Promise<void>;
  /** Signs out one device, by its id from me(). */
  removeDevice(token: string, deviceId: string): Promise<void>;
  /** Reads a recipe from a web page (the server fetches it). */
  importRecipe(token: string, url: string): Promise<ImportedRecipe>;
  push(token: string, changes: Change[]): Promise<{ accepted: number; ignored: number }>;
  pull(token: string, since: number, limit?: number): Promise<PullResult>;
  logout(token: string): Promise<void>;
  logoutAll(token: string): Promise<void>;
}

export type SyncErrorKind =
  | 'offline' // no connection, or the server couldn't be reached
  | 'wrong-password'
  | 'wrong-code' // an invite or new-password code that's wrong, used or expired
  | 'signed-out' // the device token is no longer valid (signed out elsewhere, password changed)
  | 'rate-limited'
  | 'not-configured' // the server has no sync configuration yet
  | 'server'; // anything else (the message says what: "Someone is already called Kim")

export class SyncError extends Error {
  constructor(
    readonly kind: SyncErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/**
 * How long a request may take before it counts as unreachable. A phone's home-screen
 * app can leave a request hanging after it has been in the background; without a
 * limit, sign-in sat on "Signing in…" for good.
 */
export const REQUEST_TIMEOUT_MS = 20_000;

/** Talks to the PHP API over HTTPS (same origin: /api). */
export class HttpSyncApi implements SyncApi {
  constructor(
    private readonly base = `${import.meta.env.BASE_URL}api`,
    private readonly timeoutMs = REQUEST_TIMEOUT_MS,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, token?: string, body?: unknown): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.timeoutMs);
    let res: Response;
    let json: (T & { error?: string }) | null;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
          ...(token && { 'X-Pantry-Token': token }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: abort.signal,
      });
      json = (await res.json().catch((e: unknown) => {
        if (abort.signal.aborted) throw e; // the body stalled too
        return null;
      })) as (T & { error?: string }) | null;
    } catch {
      throw new SyncError(
        'offline',
        abort.signal.aborted ? 'The server took too long to answer' : 'Can’t reach the server',
      );
    } finally {
      clearTimeout(timer);
    }
    if (res.ok && json) return json;
    const message = json?.error ?? `Server error (${res.status})`;
    if (res.status === 401) {
      const kind =
        path === '/login' ? 'wrong-password' : path === '/join' || path === '/code' ? 'wrong-code' : 'signed-out';
      throw new SyncError(kind, message);
    }
    if (res.status === 429) throw new SyncError('rate-limited', message);
    if (res.status === 503) throw new SyncError('not-configured', message);
    // A host's HTML error page or a proxy failure: treat like being offline, retry later.
    if (!json || res.status >= 502) throw new SyncError('offline', message);
    throw new SyncError('server', message);
  }

  login(name: string, password: string, device: string) {
    return this.call<SignedIn>('POST', '/login', undefined, { name, password, device });
  }

  join(code: string, password: string, device: string, start?: NewHousehold) {
    return this.call<SignedIn>('POST', '/join', undefined, { code, password, device, ...start });
  }

  me(token: string) {
    return this.call<{ user: Person; household: Household; people: PersonWithDevices[] }>('GET', '/me', token);
  }

  checkCode(code: string) {
    return this.call<CodeKind>('POST', '/code', undefined, { code });
  }

  inviteHousehold(token: string) {
    return this.call<Code>('POST', '/households/invite', token, {});
  }

  familyRecipes(token: string) {
    return this.call<{ recipes: FamilyRecipe[] }>('GET', '/family/recipes', token);
  }

  renameHousehold(token: string, name: string) {
    return this.call<Household>('POST', '/household/rename', token, { name });
  }

  invite(token: string, name: string) {
    return this.call<Code>('POST', '/invite', token, { name });
  }

  newCode(token: string, userId: string) {
    return this.call<Code>('POST', '/people/code', token, { userId });
  }

  rename(token: string, userId: string, name: string) {
    return this.call<Person>('POST', '/people/rename', token, { userId, name });
  }

  async signOutPerson(token: string, userId: string) {
    await this.call('POST', '/people/sign-out', token, { userId });
  }

  async removePerson(token: string, userId: string) {
    await this.call('POST', '/people/remove', token, { userId });
  }

  async removeDevice(token: string, deviceId: string) {
    await this.call('POST', '/devices/remove', token, { deviceId });
  }

  importRecipe(token: string, url: string) {
    return this.call<ImportedRecipe>('POST', '/recipes/import', token, { url });
  }

  push(token: string, changes: Change[]) {
    return this.call<{ accepted: number; ignored: number }>('POST', '/push', token, { changes });
  }

  pull(token: string, since: number, limit = 1000) {
    return this.call<PullResult>('GET', `/pull?since=${since}&limit=${limit}`, token);
  }

  async logout(token: string) {
    await this.call('POST', '/logout', token, {});
  }

  async logoutAll(token: string) {
    await this.call('POST', '/logout-all', token, {});
  }
}
