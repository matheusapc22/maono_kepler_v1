import { requestJson } from "../../../lib/api-transport";
import type {
  RoadmapBundle,
  RoadmapComment,
  RoadmapFilters,
  RoadmapPhase,
  RoadmapSummary,
  RoadmapTask,
  RoadmapTaskDependencies,
} from "./roadmap-types";

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  return requestJson<T>(url, init);
}

const base = (organizationId: number | string) =>
  `/api/organizations/${encodeURIComponent(organizationId)}/roadmaps`;

export async function listRoadmaps(
  organizationId: number | string,
  signal?: AbortSignal,
) {
  const { roadmaps } = await request<{ roadmaps: RoadmapSummary[] }>(base(organizationId), { signal });
  if (!Array.isArray(roadmaps) || roadmaps.some(item => String(item.organizationId) !== String(organizationId))) {
    throw new Error("Não foi possível carregar os roadmaps.");
  }
  return roadmaps;
}

export async function createRoadmap(
  organizationId: number | string,
  payload: {
    name: string;
    description?: string;
    startDate: string;
    endDate: string;
  },
) {
  return (
    await request<{ roadmap: RoadmapSummary }>(base(organizationId), {
      method: "POST",
      body: JSON.stringify(payload),
    })
  ).roadmap;
}

export async function getRoadmap(
  organizationId: number | string,
  roadmapId: number,
  filters: RoadmapFilters,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value) query.set(key, value);
  });
  return request<RoadmapBundle>(
    `${base(organizationId)}/${roadmapId}?${query}`,
    { signal },
  );
}

export async function createRoadmapTask(
  organizationId: number | string,
  roadmapId: number,
  payload: Record<string, unknown>,
) {
  return (
    await request<{ task: RoadmapTask }>(
      `${base(organizationId)}/${roadmapId}/tasks`,
      { method: "POST", body: JSON.stringify(payload) },
    )
  ).task;
}

export async function updateRoadmapTask(
  organizationId: number | string,
  roadmapId: number,
  taskId: number,
  payload: Record<string, unknown>,
) {
  return (
    await request<{ task: RoadmapTask }>(
      `${base(organizationId)}/${roadmapId}/tasks/${taskId}`,
      { method: "PATCH", body: JSON.stringify(payload) },
    )
  ).task;
}

export async function deleteRoadmapTask(
  organizationId: number | string,
  roadmapId: number,
  taskId: number,
) {
  await request(`${base(organizationId)}/${roadmapId}/tasks/${taskId}`, {
    method: "DELETE",
  });
}

const taskDependenciesUrl = (organizationId: number | string, roadmapId: number, taskId: number) =>
  `${base(organizationId)}/${roadmapId}/tasks/${taskId}/dependencies`;

export async function getTaskDependencies(organizationId: number | string, roadmapId: number, taskId: number, signal?: AbortSignal) {
  const data = await request<RoadmapTaskDependencies>(taskDependenciesUrl(organizationId, roadmapId, taskId), { signal });
  if (!Array.isArray(data?.links) || !Array.isArray(data?.candidates)) {
    throw new Error("Não foi possível carregar as dependências desta tarefa.");
  }
  return data;
}

export function linkPredecessor(organizationId: number | string, roadmapId: number, taskId: number, predecessorTaskId: number) {
  return request(taskDependenciesUrl(organizationId, roadmapId, taskId), {
    method: "POST", body: JSON.stringify({ predecessorTaskId }),
  });
}

export function removeTaskDependency(organizationId: number | string, roadmapId: number, taskId: number, dependencyId: number) {
  return request(`${taskDependenciesUrl(organizationId, roadmapId, taskId)}/${dependencyId}`, { method: "DELETE" });
}

export async function listTaskComments(
  organizationId: number | string,
  roadmapId: number,
  taskId: number,
  signal?: AbortSignal,
) {
  const { comments } = await request<{ comments: RoadmapComment[] }>(
    `${base(organizationId)}/${roadmapId}/tasks/${taskId}/comments`,
    { signal },
  );
  if (!Array.isArray(comments)) throw new Error("Não foi possível carregar os comentários.");
  return comments;
}

export async function createTaskComment(
  organizationId: number | string,
  roadmapId: number,
  taskId: number,
  content: string,
) {
  const { comments } = await request<{ comments: RoadmapComment[] }>(
    `${base(organizationId)}/${roadmapId}/tasks/${taskId}/comments`,
    { method: "POST", body: JSON.stringify({ content }) },
  );
  if (!Array.isArray(comments)) throw new Error("Não foi possível carregar os comentários.");
  return comments;
}


export async function createRoadmapPhase(organizationId: number | string, roadmapId: number, name: string) {
  const result = await request<{ phase: RoadmapPhase }>(`${base(organizationId)}/${roadmapId}/phases`, {
    method: "POST", body: JSON.stringify({ name }),
  });
  return result.phase;
}
