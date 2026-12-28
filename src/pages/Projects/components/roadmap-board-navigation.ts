import { useLayoutEffect, useRef, useState } from "react";
import type { BoardQuery } from "./roadmap-board-api";

export type BoardLink = {
  org: number; plan: number; query: BoardQuery; task?: number;
};
const keys = ["org", "plan", "objective", "horizon", "initiative", "task", "search"];
const invalid = { org: 0, plan: 0, query: { search: "", horizon: "" } } as const;

// The URL describes a selection. It must never switch the session's organization.
export function readBoardLink(): BoardLink | null {
  if (typeof window === "undefined" || !window.location?.search) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("cc_org") || !keys.some(k => params.has("rm_" + k))) return null;
  if (keys.some(k => params.getAll("rm_" + k).length > 1)) return invalid;
  const id = (key: string) => {
    const s = params.get("rm_" + key);
    if (s === null) return undefined;
    return /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s)) ? Number(s) : 0;
  };
  const org = id("org"), plan = id("plan"), task = id("task");
  const objectiveId = id("objective"), initiativeId = id("initiative");
  const search = params.get("rm_search") ?? "";
  const horizon = params.get("rm_horizon") ?? "";
  if (!org || !plan || task === 0 || objectiveId === 0 || initiativeId === 0 ||
    (task && !initiativeId) || search.length > 120 || search.includes("\0") ||
    (horizon !== "" && horizon !== "now" && horizon !== "next" && horizon !== "later" && horizon !== "unset")) return invalid;
  return { org, plan, task, query: { search, horizon, objectiveId, initiativeId } };
}

export function boardHref(link: BoardLink | null) {
  const url = new URL(window.location.href);
  for (const key of keys) url.searchParams.delete("rm_" + key);
  if (link) {
    const { org, plan, task, query } = link;
    const fields = { org, plan, initiative: query.initiativeId, task, objective: query.objectiveId,
      horizon: query.horizon, search: query.search };
    for (const [key, value] of Object.entries(fields)) if (value) url.searchParams.set("rm_" + key, String(value));
  }
  return url.pathname + url.search + url.hash;
}

export function clearBoardLink() {
  if (readBoardLink()) window.history.replaceState(window.history.state, "", boardHref(null));
}

export function useRoadmapLinkSection(select: (section: "roadmap" | "all") => void, section: string, switching: boolean) {
  const previous = useRef(section);
  const [direct, setDirect] = useState(readBoardLink);
  useLayoutEffect(() => {
    const restore = () => {
      const target = readBoardLink();
      setDirect(target);
      if (target) select("roadmap");
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [select]);
  useLayoutEffect(() => {
    if (switching || (previous.current === "roadmap" && section !== "roadmap")) { clearBoardLink(); setDirect(null); }
    if (switching && section === "roadmap") select("all");
    previous.current = section;
  }, [select, section, switching]);
  return !switching && section === "roadmap" ? direct : null;
}

export function useBoardNavigation() {
  const [link, setLink] = useState(readBoardLink);
  useLayoutEffect(() => {
    const restore = () => setLink(readBoardLink());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  function navigate(next: BoardLink | null, replace = false) {
    window.history[replace ? "replaceState" : "pushState"](window.history.state, "", boardHref(next));
    setLink(next);
  }
  return { link, navigate };
}
