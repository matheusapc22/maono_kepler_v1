import { useLayoutEffect, useRef } from "react";
import { isRegionAccessDenied, isRegionAuthenticationError } from "../../../components/loading/region-loading-policy";
import { getOrganizationLimits } from "../../../lib/api";
import type { SectionCache } from "../../../lib/section-cache";

export type LimitSnapshot = Pick<Awaited<ReturnType<typeof getOrganizationLimits>>, "limits" | "pendingRequests">;

// Both views have the same limits.view gate. The roster consumes only the
// limits summary. Pending requests are presented exclusively in Limits.
export function readLimits(cache: SectionCache, organizationId: number | string) {
  return cache.read<LimitSnapshot>("limits", async signal => {
    const { ok, limits, pendingRequests = [] } = await getOrganizationLimits(organizationId, signal);
    if (!ok || !limits?.users || !Array.isArray(pendingRequests) ||
        pendingRequests.some(item => item.organizationId != null && String(item.organizationId) !== String(organizationId))) {
      throw new Error("Não foi possível confirmar os limites da organização.");
    }
    return {
      limits,
      pendingRequests: pendingRequests.map(({ id, requestType, requestedPlan, status, reason, createdAt }) =>
        ({ id, requestType, requestedPlan, status, reason, createdAt })),
    };
  });
}

// A denied optional region must not erase a roster the user may still read.
// An expired session, in contrast, invalidates all companion requests.
export function discardDenied(cache: SectionCache, key: string, error: unknown) {
  if (isRegionAuthenticationError(error)) cache.clear();
  else if (isRegionAccessDenied(error) || (error as { status?: number })?.status === 404) cache.clear(key);
  else return false;
  return true;
}

type ScrollState = { view: string; offsets: [number, number][] };

export function useManagementScroll(cache: SectionCache, key: string, ready: boolean, view = "") {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!ready || !ref.current) return;
    const main = ref.current.closest<HTMLElement>(".mm-projects-main");
    const regions = Array.from(ref.current.querySelectorAll<HTMLElement>(".people-table-wrap, .mm-table-wrap"));
    if (main) regions.unshift(main);
    const slot = "ui:scroll:" + key;
    const previous = cache.peek<ScrollState>(slot);
    if (previous?.view === view) regions.forEach((element, index) => {
      const offset = previous.offsets[index];
      if (offset) [element.scrollLeft, element.scrollTop] = offset;
    });
    const remember = () => cache.put<ScrollState>(slot, {
      view, offsets: regions.map(element => [element.scrollLeft, element.scrollTop]),
    });
    for (const element of regions) element.addEventListener("scroll", remember, { passive: true });
    return () => {
      for (const element of regions) element.removeEventListener("scroll", remember);
    };
  }, [cache, key, ready, view]);
  return ref;
}
