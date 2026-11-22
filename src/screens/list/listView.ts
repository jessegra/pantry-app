// How the shopping list is shown while shopping: stores folded away, checked rows
// hidden. Kept for this app session only (owner: "it should still default to all
// stores"), so it survives opening an item and coming back, but a fresh start shows
// everything again.
import { useSyncExternalStore } from 'react';
import type { ID } from '../../domain/types';

interface ListView {
  collapsed: ReadonlySet<string>;
  hideChecked: boolean;
}

let view: ListView = { collapsed: new Set(), hideChecked: false };
const listeners = new Set<() => void>();
const set = (next: ListView) => {
  view = next;
  listeners.forEach((l) => l());
};

const key = (storeId: ID | null) => storeId ?? '__unassigned';

export function useListView() {
  const v = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => view,
  );
  return {
    hideChecked: v.hideChecked,
    isCollapsed: (storeId: ID | null) => v.collapsed.has(key(storeId)),
    toggleStore: (storeId: ID | null) => {
      const next = new Set(view.collapsed);
      if (!next.delete(key(storeId))) next.add(key(storeId));
      set({ ...view, collapsed: next });
    },
    setHideChecked: (hideChecked: boolean) => set({ ...view, hideChecked }),
  };
}

/** Test hook: back to everything shown. */
export function resetListView() {
  set({ collapsed: new Set(), hideChecked: false });
}
