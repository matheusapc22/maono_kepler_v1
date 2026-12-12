import { requestJson } from "../../../lib/api-transport";
import type { RoadmapSummary } from "./roadmap-types";

type Plan = Pick<RoadmapSummary, "id" | "organizationId">;
export type Resource = "objectives" | "initiatives" | "evidence" | "tasks";
export type Target = { resource: Resource; initiativeId?: number };
export type StrategyItem = {
  id: number; version: number; title: string; ownerId: number | null; status: "active" | "archived";
  problem?: string; expectedOutcome?: string; indicator?: string; baseline?: string;
  hypothesis?: string; objectiveId?: number; observedOn?: string; correctsId?: number; isPrimary?: boolean;
};
type Revision = { operationalEpoch: number; strategyVersion: number };
type Page = Revision & {
  organizationId: number; roadmapId: number; resource: Resource;
  canEdit: boolean; organizationActive: boolean; items: StrategyItem[]; nextCursor: string | null;
};
export type Snapshot = Target & Revision & {
  objectives: StrategyItem[]; initiatives: StrategyItem[]; children: StrategyItem[];
};

const endpoint = (plan: Plan) =>
  `/api/organizations/${plan.organizationId}/roadmaps/${plan.id}/strategy-edit`;

function stale(paused = false) {
  return Object.assign(new Error(), { status: 409, code: paused ? "STRATEGY_PAUSED" : "STRATEGY_STALE" });
}

// All pages participating in a form must come from the same cycle and revision.
async function readPage(plan: Plan, target: Target, signal: AbortSignal, revision?: Revision, cursor?: string) {
  const query = new URLSearchParams({ resource: target.resource, limit: "50" });
  if (target.initiativeId) query.set("initiativeId", String(target.initiativeId));
  if (cursor) query.set("cursor", cursor);
  const page = await requestJson<Page>(`${endpoint(plan)}?${query}`, { signal, cache: "no-store" });
  if (page.organizationId !== plan.organizationId || page.roadmapId !== plan.id || page.resource !== target.resource ||
    !Number.isSafeInteger(page.operationalEpoch) || !Number.isSafeInteger(page.strategyVersion)) throw new Error();
  if (!page.organizationActive) throw stale(true);
  if (!page.canEdit) throw Object.assign(new Error(), { status: 403 });
  if (revision && (revision.operationalEpoch !== page.operationalEpoch || revision.strategyVersion !== page.strategyVersion)) {
    throw stale();
  }
  return page;
}

export async function checkEditor(plan: Plan, current: Revision, signal: AbortSignal) {
  await readPage(plan, { resource: "objectives" }, signal, current);
}

export async function loadEditor(plan: Plan, target: Target, signal: AbortSignal): Promise<Snapshot> {
  const first = await readPage(plan, { resource: "objectives" }, signal);
  async function collect(list: Target, page?: Page) {
    let current = page ?? await readPage(plan, list, signal, first);
    const rows = [...current.items];
    while (current.nextCursor) {
      current = await readPage(plan, list, signal, first, current.nextCursor);
      rows.push(...current.items);
    }
    return rows;
  }
  const objectives = await collect({ resource: "objectives" }, first);
  const initiatives = target.resource === "objectives" ? [] : await collect({ resource: "initiatives" });
  const children = target.initiativeId ? await collect(target) : [];
  return {
    resource: target.resource, initiativeId: target.initiativeId, objectives, initiatives, children,
    operationalEpoch: first.operationalEpoch, strategyVersion: first.strategyVersion,
  };
}

export function saveEditor(plan: Plan, snapshot: Snapshot, selectedId: number, form: FormData, signal: AbortSignal) {
  const { resource, operationalEpoch, strategyVersion, initiativeId } = snapshot;
  const revision = { resource, operationalEpoch, strategyVersion };
  const value = (key: string) => String(form.get(key) ?? "").trim();
  function command() {
    if (resource === "tasks") {
      const link = { ...revision, initiativeId, taskId: selectedId };
      return value("action") === "unlink" ? { ...link, action: "unlink" }
        : { ...link, action: "link", isPrimary: value("action") === "primary" };
    }
    if (resource === "evidence") {
      return { ...revision, initiativeId, correctsId: selectedId || null, sourceRef: value("sourceRef"),
        observedOn: value("observedOn"), summary: value("summary") };
    }
    const item = snapshot[resource].find(row => row.id === selectedId);
    const common = { ...revision, id: item?.id, version: item?.version, title: value("title"),
      ownerId: Number(value("ownerId")) || null, status: value("status") };
    return resource === "objectives"
      ? { ...common, problem: value("problem"), expectedOutcome: value("expectedOutcome"),
        indicator: value("indicator"), baseline: value("baseline") }
      : { ...common, objectiveId: Number(value("objectiveId")), hypothesis: value("hypothesis") };
  }
  return requestJson<{ ok: true; id: number }>(endpoint(plan), {
    method: "POST", signal, headers: { "X-Maono-Strategy": "1" }, body: JSON.stringify(command()),
  });
}
