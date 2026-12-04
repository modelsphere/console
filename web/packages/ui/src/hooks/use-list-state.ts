import { useCallback, useLayoutEffect, useState, type SetStateAction } from "react";

// Keep the most recent history entry for each list. Opening the list from the
// menu or a deep link has a new key and starts with its own defaults.
const views = new Map<string, { entry: string; value: unknown }>();

export function useListState<T>(list: string, entry: string, initial: T) {
  const restore = () => {
    const saved = views.get(list);
    return saved?.entry === entry ? saved.value as T : initial;
  };
  const [snapshot, setSnapshot] = useState(() => ({ list, entry, value: restore() }));
  let current = snapshot;
  if (snapshot.list !== list || snapshot.entry !== entry) {
    current = { list, entry, value: restore() };
    setSnapshot(current);
  }
  const setState = useCallback((value: SetStateAction<T>) => {
    setSnapshot((previous) => ({ ...previous, value: typeof value === "function"
      ? (value as (previous: T) => T)(previous.value) : value }));
  }, []);
  useLayoutEffect(() => {
    views.set(current.list, { entry: current.entry, value: current.value });
  }, [current]);
  return [current.value, setState] as const;
}
