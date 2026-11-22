import { useState } from 'react';
import { usePutAway } from '../../data/hooks';
import { repo } from '../../data/repo';
import { formatQuantity } from '../../domain/rules';
import { Button } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { CreateItemSheet } from '../add/CreateItemSheet';
import styles from './Shopped.module.css';

/**
 * Bought, not in the pantry yet (owner request). Each can be added (pick its place)
 * or dismissed; the list stays until every one is, on the trip screen and at the top
 * of Inventory, so adding one or leaving the screen doesn't lose the others.
 */
export function PutAwayList() {
  const waiting = usePutAway() ?? [];
  const [adding, setAdding] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  if (!waiting.length && !adding) {
    return announce ? (
      <p className="visually-hidden" role="status">
        {announce}
      </p>
    ) : null;
  }

  return (
    <section className={styles.putAway} aria-labelledby="put-away-h">
      <h2 id="put-away-h" className={styles.putAwayTitle}>
        Bought, not in your pantry yet
      </h2>
      <p className={styles.putAwayText}>Add each to where it goes, or dismiss it if it doesn’t need tracking.</p>
      <ul className={styles.putAwayList}>
        {waiting.map((p) => (
          <li key={p.name} className={styles.putAwayRow}>
            <span className={styles.putAwayName}>
              {p.name}
              <span className={styles.putAwayQty}>bought {formatQuantity(p.quantity, p.unit)}</span>
            </span>
            <Button
              variant="secondary"
              size={44}
              onClick={() => setAdding(p.name)}
              aria-label={`Add ${p.name} to the pantry`}
            >
              Add
            </Button>
            <button
              type="button"
              className={styles.putAwayDismiss}
              aria-label={`Dismiss ${p.name}`}
              onClick={async () => {
                await repo.removePutAway(p.name);
                setAnnounce(`Dismissed ${p.name}`);
              }}
            >
              <Icon name="close" size={18} strokeWidth={2} />
            </button>
          </li>
        ))}
      </ul>
      <p className="visually-hidden" role="status">
        {announce}
      </p>

      {adding && (
        <CreateItemSheet
          key={adding}
          initialName={adding}
          onClose={() => setAdding(null)}
          onCreated={async ({ name, done }) => {
            await repo.removePutAway(adding);
            setAnnounce(`Added ${name}`);
            // "Add another" moves on to the next one waiting.
            const next = waiting.find((w) => w.name !== adding);
            setAdding(!done && next ? next.name : null);
          }}
        />
      )}
    </section>
  );
}
