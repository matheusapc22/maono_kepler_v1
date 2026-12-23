import { useSyncExternalStore } from "react";

export type WorkspaceSection = "tickets" | "files" | "roadmap" | "projects" | "management";
type Actor = {
  id?: unknown;
  role?: unknown;
  permissions?: unknown;
  deniedPermissions?: unknown;
  scopes?: unknown;
};
type Id = number | string | null | undefined;
type Pending = { controller: AbortController; promise: Promise<unknown> };
type Cached = { value: unknown; size: number };
type Listener = () => void;

const MAX_KEYS = 80;
const MAX_BYTES = 6 * 1024 * 1024;
const stores = new Map<WorkspaceSection, SectionCache>();
const actorKey = (org: Id, user?: Actor | null) => JSON.stringify([
  String(org ?? ""), String(user?.id ?? ""), user?.role, user?.permissions, user?.deniedPermissions, user?.scopes,
]);

// A result is owned by the session, not by the component that first requested it.
// Never keep File, Blob, credentials or download URLs here. Only JSON view data.
export class SectionCache {
  private values = new Map<string, Cached>();
  private pending = new Map<string, Pending>();
  private listeners = new Set<Listener>();
  private bytes = 0;
  private disposed = false;
  private version = 0;
  readonly scope: string;

  constructor(scope: string) {
    this.scope = scope;
  }

  get revision() { return this.version; }
  snapshot = () => this.version;
  subscribe = (notify: Listener) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  peek<T>(key: string): T | undefined {
    const hit = this.values.get(key);
    if (!hit) return undefined;
    this.values.delete(key);
    this.values.set(key, hit);
    return hit.value as T;
  }

  private drop(key: string) {
    this.bytes -= this.values.get(key)?.size ?? 0;
    this.values.delete(key);
  }

  put<T>(key: string, value: T) {
    if (this.disposed || value === undefined) return;
    this.drop(key);
    let size: number;
    try { size = 2 * (JSON.stringify(value).length + key.length); } catch { return; }
    if (size > MAX_BYTES) return;
    this.values.set(key, { value, size });
    this.bytes += size;
    for (const oldest of this.values.keys()) {
      if (this.bytes <= MAX_BYTES && this.values.size <= MAX_KEYS) break;
      this.drop(oldest);
    }
  }

  read<T>(key: string, load: (signal: AbortSignal) => Promise<T>, options: { force?: boolean } = {}): Promise<T> {
    if (this.disposed) return Promise.reject(new DOMException("Session changed", "AbortError"));
    if (!options.force) {
      const hit = this.peek<T>(key);
      if (hit !== undefined) return Promise.resolve(hit);
    }
    const previous = this.pending.get(key);
    if (previous) return previous.promise as Promise<T>;
    if (options.force) this.drop(key);
    const controller = new AbortController();
    const promise = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return load(controller.signal);
    }).then(result => {
      controller.signal.throwIfAborted();
      this.put(key, result);
      return result;
    }).finally(() => {
      if (this.pending.get(key)?.controller === controller) this.pending.delete(key);
    });
    this.pending.set(key, { controller, promise });
    return promise;
  }

  // Drop completed results only. Access changes and mutations still use
  // clear/invalidate so that outstanding requests are cancelled as well.
  evictCached(prefix: string, stale: (value: unknown) => boolean) {
    for (const [key, entry] of this.values) {
      if (key.startsWith(prefix) && stale(entry.value)) this.drop(key);
    }
  }

  clear(prefix = "", keepUi = false) {
    const match = (key: string) => key.startsWith(prefix) && !(keepUi && key.startsWith("ui:"));
    for (const key of this.values.keys()) if (match(key)) this.drop(key);
    for (const [key, operation] of this.pending) {
      if (!match(key)) continue;
      this.pending.delete(key);
      operation.controller.abort();
    }
  }

  invalidate(prefix = "") {
    if (this.disposed) return;
    this.clear(prefix, true);
    this.version++;
    this.listeners.forEach(notify => notify());
  }

  dispose() {
    this.disposed = true;
    this.clear();
    this.listeners.clear();
  }
}

export function getSectionCache(section: WorkspaceSection, organizationId: Id, user?: Actor | null): SectionCache {
  const scope = actorKey(organizationId, user);
  const current = stores.get(section);
  if (current?.scope === scope) return current;
  current?.dispose();
  const cache = new SectionCache(scope);
  stores.set(section, cache);
  return cache;
}

export function useSectionCache(section: WorkspaceSection, organizationId: Id, user?: Actor | null) {
  const cache = getSectionCache(section, organizationId, user);
  useSyncExternalStore(cache.subscribe, cache.snapshot, cache.snapshot);
  return cache;
}

export function resetSectionCaches() {
  for (const cache of stores.values()) cache.dispose();
  stores.clear();
}

export function invalidateSection(section: WorkspaceSection, prefix?: string) {
  stores.get(section)?.invalidate(prefix);
}

export function syncSectionSession(organizationId: Id, user?: Actor | null) {
  const scope = actorKey(organizationId, user);
  if (!organizationId || !user?.id || [...stores.values()].some(cache => cache.scope !== scope)) {
    resetSectionCaches();
  }
}
