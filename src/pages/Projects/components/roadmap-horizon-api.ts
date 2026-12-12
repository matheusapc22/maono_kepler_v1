import { requestJson } from "../../../lib/api-transport";
import type { RoadmapSummary } from "./roadmap-types";

export type Plan = Pick<RoadmapSummary, "id" | "organizationId" | "name">;
export const horizons = { now: "Agora", next: "Próximo", later: "Depois" };
export const decisions = {
  manager: "Admin gestor",
  intervention: "Intervenção do Super Admin",
  fallback: "Super Admin sem gestor vigente",
};

type Horizon = keyof typeof horizons;
type Revision = { governanceVersion: number; operationalEpoch: number; decisionMode: keyof typeof decisions };
type Initiative = {
  id: number; title: string; status: "active" | "archived"; version: number;
  horizon: Horizon | null; nextReviewOn: string | null;
};
type Resources = {
  initiatives: Initiative;
  evidence: { id: number; initiativeId: number; observedOn: string; correctsId: number | null };
  history: {
    id: number; initiativeId: number; actorId: number; decisionMode: keyof typeof decisions;
    beforeHorizon: Horizon | null; afterHorizon: Horizon; reason: string;
    createdAt: string; nextReviewOn: string; evidenceId: number | null;
  };
};
type Resource = keyof Resources;
type Page<K extends Resource> = Revision & {
  organizationId: number; roadmapId: number; organizationActive: boolean;
  resource: K; items: Resources[K][]; nextCursor: string | null;
};
export type Snapshot = Revision & {
  initiatives: Initiative[]; selected?: Initiative;
  evidence: Resources["evidence"][]; history: Resources["history"][];
};
export type Draft = { horizon: string; reason: string; nextReviewOn: string; evidenceId: string };

const endpoint = (plan: Plan) =>
  `/api/organizations/${plan.organizationId}/roadmaps/${plan.id}/horizon`;

function stale() {
  return Object.assign(new Error(), { status: 409, code: "HORIZON_STALE" });
}

async function read<K extends Resource>(plan: Plan, signal: AbortSignal, resource: K,
  revision?: Revision, initiativeId?: number, cursor?: string) {
  const query = new URLSearchParams({ resource, limit: "50" });
  if (initiativeId) query.set(resource === "initiatives" ? "id" : "initiativeId", String(initiativeId));
  if (cursor) query.set("cursor", cursor);
  const page = await requestJson<Page<K>>(`${endpoint(plan)}?${query}`, { signal, cache: "no-store" });
  if (page.organizationId !== plan.organizationId || page.roadmapId !== plan.id || page.resource !== resource ||
    !Number.isSafeInteger(page.governanceVersion) || !Number.isSafeInteger(page.operationalEpoch)) throw new Error();
  if (page.organizationActive === false) throw Object.assign(new Error(), { status: 409, code: "STRATEGY_PAUSED" });
  if (page.organizationActive !== true || !Object.hasOwn(decisions, page.decisionMode)) throw new Error();
  if (revision && (page.governanceVersion !== revision.governanceVersion ||
    page.operationalEpoch !== revision.operationalEpoch || page.decisionMode !== revision.decisionMode)) throw stale();
  return page;
}

// A focus or Gantt refresh may invalidate an open form but never renews it.
export async function verifyDecision(plan: Plan, signal: AbortSignal, current: Snapshot) {
  const page = await read(plan, signal, "initiatives", current, current.selected?.id);
  if (current.selected && (page.items[0]?.id !== current.selected.id ||
    page.items[0].version !== current.selected.version)) throw stale();
}

export async function loadDecision(plan: Plan, signal: AbortSignal, initiativeId?: number, revision?: Revision): Promise<Snapshot> {
  const first = await read(plan, signal, "initiatives", revision);
  async function collect<K extends Resource>(resource: K, start?: Page<K>) {
    const parent = resource === "initiatives" ? undefined : initiativeId;
    let page = start ?? await read(plan, signal, resource, first, parent);
    const rows = [...page.items];
    while (page.nextCursor) {
      page = await read(plan, signal, resource, first, parent, page.nextCursor);
      rows.push(...page.items);
    }
    return rows;
  }
  const initiatives = (await collect("initiatives", first)).filter(item => item.status === "active");
  const selected = initiatives.find(item => item.id === initiativeId);
  const evidence = selected ? await collect("evidence") : [];
  const history = selected ? await collect("history") : [];
  if ([...evidence, ...history].some(row => row.initiativeId !== initiativeId)) throw new Error();
  const corrected = new Set(evidence.map(item => item.correctsId));
  return {
    initiatives, selected, evidence: evidence.filter(item => !corrected.has(item.id)), history,
    governanceVersion: first.governanceVersion, operationalEpoch: first.operationalEpoch, decisionMode: first.decisionMode,
  };
}

export function saveDecision(plan: Plan, signal: AbortSignal, current: Snapshot, draft: Draft, key: string) {
  if (!current.selected) throw stale();
  return requestJson<{ ok: true; eventId: number; initiativeVersion: number; replayed: boolean }>(endpoint(plan), {
    method: "POST", signal, headers: { "Idempotency-Key": key, "X-Maono-Strategy": "1" },
    body: JSON.stringify({
      initiativeId: current.selected.id, initiativeVersion: current.selected.version,
      governanceVersion: current.governanceVersion, operationalEpoch: current.operationalEpoch,
      horizon: draft.horizon, reason: draft.reason.trim(), nextReviewOn: draft.nextReviewOn,
      evidenceId: Number(draft.evidenceId) || null,
    }),
  });
}
