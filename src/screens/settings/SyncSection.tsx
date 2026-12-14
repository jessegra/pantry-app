import { useEffect, useState } from 'react';
import { guessDeviceName, getSync, useSyncStatus } from '../../data/sync';
import { SyncError } from '../../data/sync/api';
import type { CodeKind } from '../../data/sync/api';
import type { SignInStep } from '../../data/sync/engine';
import { plural } from '../../domain/text';
import { Button } from '../../ui/Button';
import { ConfirmSheet } from '../../ui/ConfirmSheet';
import sheetStyles from '../../ui/Sheet.module.css';
import { Sheet } from '../../ui/Sheet';
import { useSubmitOnce } from '../../ui/useSubmitOnce';
import { downloadBackup } from './downloadBackup';
import { PeopleSection } from './PeopleSection';
import { PasswordField } from '../../ui/PasswordField';
import { syncStatusText } from './syncText';
import styles from './Settings.module.css';

const SITE = typeof location === 'undefined' ? 'this site' : location.host;

/** Longer than the 20 s request limit, so a slow server reports itself first. */
const SIGN_IN_LIMIT_MS = 30_000;

class StuckError extends Error {
  constructor(readonly step: SignInStep) {
    super(step);
  }
}

/** Plain-language reasons a sign-in failed. */
function signInError(e: unknown): string {
  if (e instanceof StuckError) {
    return e.step === 'saving'
      ? 'The server said yes, but saving on this phone is stuck. Close the app fully (swipe it away), open it again, and check Settings → More → Sync: it may already be signed in. (Stuck while saving.)'
      : 'Still waiting for the server after 30 seconds. Check the connection and try again. (Stuck at the server.)';
  }
  if (!(e instanceof SyncError)) return 'Something went wrong. Try again.';
  switch (e.kind) {
    case 'wrong-password':
      return 'That name and password don’t match.';
    case 'wrong-code':
      return 'That code isn’t right, or it has expired. Ask for a new one.';
    case 'offline':
      return e.message === 'The server took too long to answer'
        ? 'The server took too long to answer. Check the connection and try again.'
        : 'Can’t reach the server. Check the connection and try again.';
    case 'rate-limited':
      return 'Too many tries. Wait a few minutes, then try again.';
    case 'not-configured':
      return 'Sync isn’t set up on the server yet.';
    default:
      return e.message;
  }
}

type Choice = { serverEmpty: boolean; newHousehold?: boolean } | null;
type Confirm = 'signOut' | 'signOutEverywhere' | null;

/** Settings → More → Sync (docs/SYNC_PLAN.md). */
export function SyncSection() {
  const status = useSyncStatus();
  const sync = getSync();
  const [mode, setMode] = useState<'password' | 'code'>('password');
  const [forgot, setForgot] = useState(false);
  const [step, setStep] = useState<SignInStep | null>(null);
  const [name, setName] = useState(status.user?.name ?? '');
  const [code, setCode] = useState('');
  // What the code turned out to be, after Next: the questions that follow depend on it.
  const [codeKind, setCodeKind] = useState<CodeKind | null>(null);
  const [newName, setNewName] = useState('');
  const [householdName, setHouseholdName] = useState('');
  const [password, setPassword] = useState('');
  const [device, setDevice] = useState(guessDeviceName);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<Choice>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, submit] = useSubmitOnce();
  const [now, setNow] = useState(() => Date.now());

  // Keep "Synced 2 minutes ago" current.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const signedOut = status.phase === 'signed-out';
  const connected = !signedOut && status.phase !== 'disconnected';

  /** Step one of a code: what is it for? (Nothing is used up.) */
  const checkCode = () =>
    submit(async () => {
      setError('');
      try {
        setCodeKind(await sync.checkCode(code));
      } catch (e) {
        setError(signInError(e));
      }
    });

  const signIn = () =>
    submit(async () => {
      setError('');
      let current: SignInStep = 'server';
      const onStep = (s: SignInStep) => {
        current = s;
        setStep(s);
      };
      // Never an endless spinner: after a while, say which step it's stuck on.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooLong = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new StuckError(current)), SIGN_IN_LIMIT_MS);
      });
      try {
        const dev = device.trim() || guessDeviceName();
        const start =
          codeKind?.kind === 'household' ? { name: newName.trim(), household: householdName.trim() } : undefined;
        const attempt =
          mode === 'code'
            ? sync.join(code, password, dev, onStep, start)
            : sync.signIn(name.trim(), password, dev, onStep);
        const { serverEmpty, resumed } = await Promise.race([attempt, tooLong]);
        setPassword('');
        setCode('');
        setCodeKind(null);
        if (!resumed) setChoice({ serverEmpty, newHousehold: !!start });
      } catch (e) {
        setError(signInError(e));
      } finally {
        clearTimeout(timer);
        setStep(null);
      }
    });

  return (
    <section className={styles.section} aria-labelledby="sync-h">
      <h2 id="sync-h" className={styles.sectionLabel}>
        Sync
      </h2>

      {connected ? (
        <div className={styles.syncBox}>
          <p className={styles.syncStatus} role="status" data-phase={status.phase}>
            {syncStatusText(status, now)}
          </p>
          {status.device && (
            <p className={styles.footnoteTight}>
              This device: {status.device}
              {status.user && ` · signed in as ${status.user.name}`}
            </p>
          )}
          <div className={styles.addButtons} data-flush="true">
            <Button variant="secondary" onClick={() => void sync.syncNow()} disabled={status.phase === 'syncing'}>
              Sync now
            </Button>
            <Button variant="neutral" onClick={() => setConfirm('signOut')}>
              Sign out
            </Button>
          </div>
          <Button variant="text" size={44} className={styles.textLeft} onClick={() => setConfirm('signOutEverywhere')}>
            Sign out all devices…
          </Button>
          <PeopleSection />
        </div>
      ) : (
        <form
          className={styles.syncBox}
          onSubmit={(e) => {
            e.preventDefault();
            void (mode === 'code' && !codeKind ? checkCode() : signIn());
          }}
        >
          <p className={styles.footnoteTight}>
            {signedOut
              ? status.message
              : `Keep this pantry on ${SITE} and in step across your phones. It still works offline.`}
          </p>
          {signedOut && status.pending > 0 && (
            <p className={styles.footnoteTight}>
              {plural(status.pending, 'change')} on this device will sync after signing in.
            </p>
          )}
          {mode === 'password' ? (
            <>
              <label className={sheetStyles.field}>
                <span className={sheetStyles.label}>Your name</span>
                <input
                  className={sheetStyles.textInput}
                  autoComplete="username"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <PasswordField label="Password" autoComplete="current-password" value={password} onChange={setPassword} />
            </>
          ) : !codeKind ? (
            <label className={sheetStyles.field}>
              <span className={sheetStyles.label}>Invite or sign-in code</span>
              <input
                className={sheetStyles.textInput}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="ABCD-EFGH"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          ) : (
            <>
              <p className={styles.codeFor} role="status">
                {codeKind.kind === 'person'
                  ? `Joining as ${codeKind.name}.`
                  : codeKind.kind === 'reset'
                    ? `A new password for ${codeKind.name}.`
                    : 'This code starts your own household, with its own pantry, list and recipes. Nobody else sees them.'}
              </p>
              {codeKind.kind === 'household' && (
                <>
                  <label className={sheetStyles.field}>
                    <span className={sheetStyles.label}>Your name</span>
                    <input
                      className={sheetStyles.textInput}
                      autoComplete="username"
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                    />
                  </label>
                  <label className={sheetStyles.field}>
                    <span className={sheetStyles.label}>Name for your household</span>
                    <input
                      className={sheetStyles.textInput}
                      autoComplete="off"
                      placeholder={newName.trim() ? `${newName.trim()}’s home` : 'My apartment'}
                      value={householdName}
                      onChange={(e) => setHouseholdName(e.target.value)}
                    />
                  </label>
                </>
              )}
              <PasswordField
                label={codeKind.kind === 'reset' ? 'Choose a new password' : 'Choose a password'}
                autoComplete="new-password"
                value={password}
                onChange={setPassword}
                hint="At least 8 characters. You’ll use it with your name to sign in on other devices."
              />
            </>
          )}
          {!signedOut && (mode === 'password' || codeKind) && (
            <label className={sheetStyles.field}>
              <span className={sheetStyles.label}>Name for this device</span>
              <input className={sheetStyles.textInput} value={device} onChange={(e) => setDevice(e.target.value)} />
            </label>
          )}
          {error && (
            <p className={styles.error} data-flush="true" role="alert">
              {error}
            </p>
          )}
          <Button
            type="submit"
            disabled={
              busy ||
              (mode === 'password'
                ? !password
                : !codeKind
                  ? !code.trim()
                  : password.length < 8 || (codeKind.kind === 'household' && !newName.trim()))
            }
          >
            {busy
              ? mode === 'code' && !codeKind
                ? 'Checking the code…'
                : step === 'saving'
                  ? 'Saving on this phone…'
                  : 'Checking with the server…'
              : mode === 'code'
                ? !codeKind
                  ? 'Next'
                  : codeKind.kind === 'household'
                    ? 'Start my household'
                    : codeKind.kind === 'reset'
                      ? 'Set password'
                      : 'Join'
                : signedOut
                  ? 'Sign in again'
                  : 'Connect'}
          </Button>
          {codeKind && (
            <Button
              variant="text"
              size={44}
              className={styles.textLeft}
              onClick={() => {
                setCodeKind(null);
                setPassword('');
                setError('');
              }}
            >
              Use a different code
            </Button>
          )}
          <Button
            variant="text"
            size={44}
            className={styles.textLeft}
            onClick={() => {
              setMode(mode === 'code' ? 'password' : 'code');
              setCodeKind(null);
              setPassword('');
              setError('');
            }}
          >
            {mode === 'code' ? 'Sign in with a password instead' : 'I have a code'}
          </Button>
          {mode === 'password' && (
            <>
              <Button
                variant="text"
                size={44}
                className={styles.textLeft}
                aria-expanded={forgot}
                onClick={() => setForgot(!forgot)}
              >
                Forgot your password?
              </Button>
              {forgot && (
                <div className={styles.forgot}>
                  <p>You’ll need a sign-in code, then you choose a new password with it.</p>
                  <ul>
                    <li>
                      <strong>Still signed in on another device?</strong> There, go to Settings → More → Sync → People,
                      tap your name, and tap Get a sign-in code.
                    </li>
                    <li>
                      <strong>Or ask someone else in your household</strong> to do the same from their phone, tapping
                      your name.
                    </li>
                  </ul>
                  <p>Then tap “I have a code” here.</p>
                </div>
              )}
            </>
          )}
        </form>
      )}

      {choice && (
        <FirstConnection
          serverEmpty={choice.serverEmpty}
          newHousehold={!!choice.newHousehold}
          onDone={() => setChoice(null)}
        />
      )}

      {confirm === 'signOut' && (
        <ConfirmSheet
          title="Sign out of sync?"
          consequence="This device stops syncing. Everything on it stays here. Sign in again any time to pick up where it left off."
          confirmLabel="Sign out"
          onConfirm={() => sync.signOut()}
          onClose={() => setConfirm(null)}
        />
      )}
      {confirm === 'signOutEverywhere' && (
        <ConfirmSheet
          title="Sign out every device?"
          consequence="For a lost phone. Every device of everyone in your household, this one included, needs to sign in again. Nothing on any of them is lost."
          confirmLabel="Sign out all"
          onConfirm={async () => {
            try {
              await sync.signOutEverywhere();
            } catch (e) {
              setError(signInError(e));
            }
          }}
          onClose={() => setConfirm(null)}
        />
      )}
    </section>
  );
}

/** After the password: upload this pantry (empty server) or take the server's. */
function FirstConnection({
  serverEmpty,
  newHousehold,
  onDone,
}: {
  serverEmpty: boolean;
  /** Just started a household with a code: its pantry starts from this phone's. */
  newHousehold: boolean;
  onDone: () => void;
}) {
  const sync = getSync();
  const [busy, submit] = useSubmitOnce();
  const [saved, setSaved] = useState('');
  const start = (fn: () => Promise<void>) =>
    submit(async () => {
      await fn();
      onDone();
    });
  const cancel = () => {
    void sync.cancelSignIn();
    onDone();
  };

  if (serverEmpty) {
    return (
      <Sheet
        open
        onClose={cancel}
        title={newHousehold ? 'Start your pantry' : 'Upload this pantry?'}
        description={
          newHousehold
            ? 'Your household starts with what’s on this phone. On a new phone that’s the sample pantry (Milk, Eggs, a few stores and recipes): change or delete it as you go.'
            : "Nothing is on the server yet. This device's pantry, list, locations and stores become the shared copy that your other phones use."
        }
        actions={
          <>
            <Button variant="neutral" onClick={cancel}>
              Cancel
            </Button>
            <Button onClick={() => void start(() => sync.startWithThisDevice())} disabled={busy}>
              {newHousehold ? 'Start' : 'Upload'}
            </Button>
          </>
        }
      />
    );
  }
  return (
    <Sheet
      open
      onClose={cancel}
      title="Use the pantry on the server?"
      description="The server already has a pantry. This device's own data is replaced by it. Export a backup first if there's anything here to keep."
      actions={
        <>
          <Button variant="neutral" onClick={cancel}>
            Cancel
          </Button>
          <Button onClick={() => void start(() => sync.startWithServerData())} disabled={busy}>
            Use the server’s
          </Button>
        </>
      }
    >
      <Button variant="secondary" onClick={async () => setSaved(`Saved ${await downloadBackup()}.`)}>
        Export a backup first
      </Button>
      {saved && (
        <p className={styles.footnoteTight} role="status">
          {saved}
        </p>
      )}
    </Sheet>
  );
}
