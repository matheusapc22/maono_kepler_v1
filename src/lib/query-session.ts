const prefix = "maono:query:";
// Keep the mounted app usable when storage is unavailable or its quota is full.
const fallback = new Map<string, string | null>();

export function readSessionQuery(key: string): string | null {
  if (fallback.has(key)) return fallback.get(key) ?? null;
  try {
    return window.sessionStorage.getItem(prefix + key);
  } catch {
    return null;
  }
}

export function writeSessionQuery(key: string, value: string | null) {
  try {
    if (value === null) window.sessionStorage.removeItem(prefix + key);
    else window.sessionStorage.setItem(prefix + key, value);
    fallback.delete(key);
  } catch {
    fallback.set(key, value);
  }
}

// Called only with confirmed session data. Switching organizations keeps the
// same person's separate queries, including if the switch is rejected.
export function syncQuerySession(userId: number | string | null) {
  const owner = userId == null ? null : String(userId);
  const previous = readSessionQuery("owner");
  if (!owner || (previous && previous !== owner)) {
    fallback.clear();
    try {
      const storage = window.sessionStorage;
      for (let index = storage.length - 1; index >= 0; index--) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) storage.removeItem(key);
      }
    } catch {
      // Unavailable storage never blocks signing out.
    }
  }
  if (owner && previous !== owner) writeSessionQuery("owner", owner);
}
