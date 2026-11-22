import type { Item } from '../../domain/types';
import { formatAmount, formatQuantity, isSetUp } from '../../domain/rules';
import { tripSummary, type TripResult } from '../../domain/trip';
import { ButtonLink } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { PutAwayList } from './PutAwayList';
import styles from './Shopped.module.css';

interface Props {
  results: TripResult[];
  houseUpdates: number;
  itemsById: Map<string, Item>;
}

/** ShoppedDone.dc.html: "Trip logged" and what changed. */
export function TripDone({ results, houseUpdates, itemsById }: Props) {
  const after = (r: Extract<TripResult, { kind: 'bought' }>) => {
    const item = r.itemId ? itemsById.get(r.itemId) : undefined;
    return item && isSetUp(item) ? `now ${formatAmount(item)}` : 'untracked';
  };

  return (
    <div className={styles.done}>
      <div className={styles.doneHead}>
        <span className={styles.doneIcon}>
          <Icon name="check" size={28} strokeWidth={2.4} />
        </span>
        <h1 className={styles.doneTitle}>Trip logged</h1>
        <p className={styles.subtitle}>
          {tripSummary(results)}
          {houseUpdates > 0 &&
            ` Updated ${houseUpdates} ${houseUpdates === 1 ? 'amount' : 'amounts'} around the house.`}
        </p>
      </div>

      {results.length > 0 && (
        <ul className={styles.summary}>
          {results.map((r) =>
            r.kind === 'bought' ? (
              <li key={r.entryId} className={styles.summaryRow}>
                <span className={styles.summaryName}>{r.name}</span>
                <span className={styles.summaryQty}>+{formatQuantity(r.quantity, r.unit)}</span>
                <span className={styles.summaryAfter}>{after(r)}</span>
              </li>
            ) : (
              <li key={r.entryId} className={styles.summaryRow} data-skipped="true">
                <span className={styles.summaryName}>{r.name}</span>
                <span className={styles.summaryQty}>Skipped</span>
                <span className={styles.summaryAfter} />
              </li>
            ),
          )}
        </ul>
      )}

      <PutAwayList />

      <div className={styles.grow} />
      <div className={styles.doneActions}>
        <ButtonLink to="/" size={56}>
          Back to inventory
        </ButtonLink>
        <ButtonLink to="/list" variant="text" size={44}>
          View shopping list
        </ButtonLink>
      </div>
    </div>
  );
}
