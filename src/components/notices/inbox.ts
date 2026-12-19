import { requestJson } from "../../lib/api-transport";
import { invalidateNotices, NOTICE_CHANGED, NOTICE_SESSION_READY, NOTICE_SESSION_RESET } from "./notice-events";

type Entry = { promise: Promise<unknown>; controller: AbortController; expires: number };
const entries = new Map<string, Entry>();
type Subscriber = (event: "refresh" | "discard" | "revalidate") => void;
const subscribers = new Map<Subscriber, string>();
let timer: number | undefined;

export function clearInboxes() {
  for (const entry of entries.values()) entry.controller.abort();
  entries.clear();
}

// Both the global bell and the ticket inbox read the same active folder.
export function readInbox<T>(scope: string, url: string, reuse = false): Promise<T> {
  const [path, query] = url.split("?");
  const params = new URLSearchParams(query);
  if (!params.has("folder")) params.set("folder", "active");
  params.sort();
  const key = JSON.stringify([scope, path, params.toString()]);
  const previous = entries.get(key);
  if (previous && (!previous.expires || (reuse && previous.expires > Date.now()))) {
    return previous.promise as Promise<T>;
  }
  const controller = new AbortController();
  const promise = requestJson<T>(url, { signal: controller.signal, cache: "no-store" })
    .then(value => {
      controller.signal.throwIfAborted();
      const current = entries.get(key);
      if (current?.controller === controller) {
        if (params.has("before") || params.get("folder") !== "active") entries.delete(key);
        else current.expires = Date.now() + 60000;
      }
      return value;
    }).catch(error => {
      if (entries.get(key)?.controller === controller) {
        entries.delete(key);
        if (error?.status === 401 || error?.status === 403) discardInboxAccess(scope);
      }
      throw error;
    });
  entries.set(key, { controller, promise, expires: 0 });
  return promise;
}

function refresh() {
  if (!document.hidden) subscribers.forEach((_scope, notify) => notify("refresh"));
}
function changed() {
  clearInboxes();
  refresh();
}

// Reads and writes can lose access independently of the workspace revision check.
// Do not retry a denied request until an explicit refresh or a new access check.
export function discardInboxAccess(scope: string) {
  if (![...subscribers.values()].includes(scope)) return;
  clearInboxes();
  subscribers.forEach((current, notify) => { if (current === scope) notify("discard"); });
}

export function revalidateInboxes() {
  clearInboxes();
  subscribers.forEach((_scope, notify) => notify("revalidate"));
}

// A completed mutation still belongs to its scope after its component unmounts.
export function inboxWriteCompleted(scope: string) {
  if ([...subscribers.values()].includes(scope)) invalidateNotices();
}

export function watchInboxes(scope: string, notify: Subscriber) {
  if (!subscribers.size) {
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener(NOTICE_CHANGED, changed);
    window.addEventListener(NOTICE_SESSION_RESET, clearInboxes);
    window.addEventListener(NOTICE_SESSION_READY, clearInboxes);
    timer = window.setInterval(refresh, 60000);
  }
  subscribers.set(notify, scope);
  return () => {
    subscribers.delete(notify);
    if (subscribers.size) return;
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
    window.removeEventListener(NOTICE_CHANGED, changed);
    window.removeEventListener(NOTICE_SESSION_RESET, clearInboxes);
    window.removeEventListener(NOTICE_SESSION_READY, clearInboxes);
    window.clearInterval(timer);
    clearInboxes();
  };
}
