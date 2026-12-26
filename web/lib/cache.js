import { useState } from 'react';

// What was last on screen, so going back to a page shows it at once while it refreshes.
const saved = new Map();
export const clearCache = () => saved.clear();

export function useCached(key, initial) {
  const [value, setValue] = useState(() => saved.get(key) ?? initial);
  const update = (next) => setValue((previous) => {
    const result = typeof next === 'function' ? next(previous) : next;
    saved.set(key, result);
    return result;
  });
  return [value, update];
}
