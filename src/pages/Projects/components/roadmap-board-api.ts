import { requestJson } from "../../../lib/api-transport";
import { getRoadmap } from "./roadmap-api";
import { DEFAULT_ROADMAP_FILTERS, type RoadmapBundle } from "./roadmap-types";
import type { BoardLink } from "./roadmap-board-navigation";

export type BoardHorizon = "now" | "next" | "later";
export type BoardQuery = {
  search: string; objectiveId?: number; horizon: "" | BoardHorizon | "unset"; initiativeId?: number;
};
export type BoardObjective = {
  id: number; title: string; problem: string | null; expectedOutcome: string | null;
  indicator: string | null; baseline: string | null; ownerName: string | null;
};
export type BoardItem = {
  id: number; objectiveId: number; title: string; hypothesis: string | null;
  horizon: BoardHorizon | null; nextReviewOn: string | null; ownerName: string | null;
  version: number; taskCount: number;
};
export type BoardDetail = BoardItem & {
  hasMoreEvidence: boolean; hasMoreHistory: boolean;
  tasks: { id: number; title: string; isPrimary: boolean }[];
  evidence: { id: number; observedOn: string; correctsId: number | null }[];
  history: { id: number; actorId: number; decisionMode: "manager" | "intervention" | "fallback";
    beforeHorizon: BoardHorizon | null; afterHorizon: BoardHorizon; reason: string;
    nextReviewOn: string; initiativeVersion: number; createdAt: string; evidenceId: number | null }[];
};
export type BoardData = {
  organizationId: number; organizationName: string; roadmapId: number; roadmapName: string;
  organizationActive: boolean; governanceVersion: number; operationalEpoch: number;
  managerName: string | null; canEdit: boolean; decisionMode: "manager" | "intervention" | "fallback" | null;
  objectives: BoardObjective[]; counts: Record<BoardHorizon | "unset", number>; total: number;
  items: BoardItem[]; detail: BoardDetail | null; nextCursor: string | null;
};
export type BoardProps = {
  data: BoardData; query: BoardQuery; bundle: RoadmapBundle | null; busy: boolean;
  onQuery: (patch: Partial<BoardQuery>) => void; onRefresh: () => void; onMore: () => void;
  taskHref: (taskId: number) => string; onTask: (taskId: number) => void;
};

export type BoardResult = { data: BoardData; bundle: RoadmapBundle | null };

export async function readStrategyPlans(org: number, signal: AbortSignal) {
  const response = await requestJson<{ organizationId: number; organizationActive: boolean;
    plans: { id: number; name: string }[] }>(`/api/organizations/${org}/roadmaps/strategy-plans?pausedOnly=1`,
    { signal, cache: "no-store" });
  return response.organizationId === org && !response.organizationActive ? response.plans : [];
}

export async function readBoard(link: BoardLink, signal: AbortSignal, pausedOnly: boolean, cursor?: string): Promise<BoardResult> {
  const { org, plan, query, task } = link;
  const params = new URLSearchParams();
  if (pausedOnly) params.set("pausedOnly", "1");
  for (const [key, value] of Object.entries({ ...query, taskId: task, cursor })) {
    if (value) params.set(key, String(value));
  }
  const read = async () => {
    const result = await requestJson<BoardData>(`/api/organizations/${org}/roadmaps/${plan}/board?${params}`,
      { signal, cache: "no-store" });
    if ((pausedOnly && result.organizationActive) || result.organizationId !== org || result.roadmapId !== plan || result.detail?.id !== query.initiativeId ||
      (task && !result.detail?.tasks.some(t => t.id === task))) throw new Error("Invalid board scope");
    return result;
  };
  const data = await read();
  if (task && !data.organizationActive) throw new Error("Gantt unavailable");
  if (pausedOnly) return { data, bundle: null };
  if (!task && !(data.canEdit || data.decisionMode)) return { data, bundle: null };
  // Gantt independently authorizes the task and supplies the canonical E1 forms.
  // Never reuse a filtered or paginated copy of the execution view.
  const bundle = await getRoadmap(org, plan, DEFAULT_ROADMAP_FILTERS, signal).catch(error => {
    if (signal.aborted || task) throw error;
    return null;
  });
  if (!bundle?.strategyBoard || bundle.roadmap.id !== plan || Number(bundle.roadmap.organizationId) !== org) {
    if (task) throw new Error("Gantt unavailable");
    // A pause may have intervened. Only an independent E1 read may keep the board visible.
    return { data: await read(), bundle: null };
  }
  if (task && !bundle.tasks.some(t => t.id === task && t.roadmapId === plan)) throw new Error("Task unavailable");
  return { data, bundle };
}
