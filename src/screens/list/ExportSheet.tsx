import { useState } from 'react';
import { exportList, exportText } from '../../domain/list';
import type { StoreGroup } from '../../domain/rules';
import type { ID, Item } from '../../domain/types';
import { Button } from '../../ui/Button';
import { Chip } from '../../ui/Chip';
import { Sheet } from '../../ui/Sheet';
import sheetStyles from '../../ui/Sheet.module.css';
import styles from './List.module.css';

/**
 * Export list (owner request): what's still to get, for every store or one store,
 * as text to send to any app (messages, notes, a shopping service). Instacart comes
 * later, once there's a developer key.
 */
export function ExportSheet({
  groups,
  itemsById,
  onClose,
}: {
  groups: StoreGroup[];
  itemsById: Map<ID, Item>;
  onClose: () => void;
}) {
  const stores = groups.filter((g) => g.storeId !== null);
  const [store, setStore] = useState<ID | 'all'>('all');
  const [withBackup, setWithBackup] = useState(false);
  const [status, setStatus] = useState('');
  const sections = exportList(groups, store, itemsById, withBackup);
  const text = exportText(sections);
  const title = store === 'all' ? 'Shopping list' : `Shopping list: ${groups.find((g) => g.storeId === store)?.name}`;

  const send = async () => {
    setStatus('');
    try {
      if (navigator.share) {
        await navigator.share({ title, text });
      } else {
        await navigator.clipboard.writeText(text);
        setStatus('Copied. Paste it wherever you need it.');
      }
    } catch {
      // The share menu was closed: nothing to do.
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied. Paste it wherever you need it.');
    } catch {
      setStatus('Couldn’t copy here. Use Send instead.');
    }
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="Export list"
      description="What’s still to get, as text for any app."
      actions={
        <>
          <Button variant="neutral" onClick={() => void copy()} disabled={!text}>
            Copy
          </Button>
          <Button onClick={() => void send()} disabled={!text}>
            Send
          </Button>
        </>
      }
    >
      <div className={sheetStyles.field}>
        <span id="export-store" className={sheetStyles.label}>
          Which store
        </span>
        <div role="radiogroup" aria-labelledby="export-store" className={sheetStyles.chips}>
          <Chip kind="radio" selected={store === 'all'} onClick={() => setStore('all')}>
            All stores
          </Chip>
          {stores.map((g) => (
            <Chip key={g.storeId} kind="radio" selected={store === g.storeId} onClick={() => setStore(g.storeId!)}>
              {g.name}
            </Chip>
          ))}
        </div>
      </div>
      {store !== 'all' && (
        <label className={styles.checkRow}>
          <input type="checkbox" checked={withBackup} onChange={(e) => setWithBackup(e.target.checked)} />
          <span>Also things that have this as their backup store</span>
        </label>
      )}
      {text ? (
        <pre className={styles.exportPreview} aria-label="What will be sent">
          {text}
        </pre>
      ) : (
        <p className={styles.exportNote}>Nothing left to get here.</p>
      )}
      {status && (
        <p className={styles.exportNote} role="status">
          {status}
        </p>
      )}
    </Sheet>
  );
}
