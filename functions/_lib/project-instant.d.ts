export function normalizeProjectInstant(value: unknown): string | undefined;
export function projectEventTimes(project: { createdAt?: unknown; updatedAt?: unknown }): {
  createdAt: string | undefined;
  updatedAt: string | undefined;
};
