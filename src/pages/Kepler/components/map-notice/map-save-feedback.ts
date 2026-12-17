type SaveMessage = { route: string; message: string };
export type MapSaveNoticeData = SaveMessage & { tone: "success" | "error" };
export type SaveFeedback = MapSaveNoticeData | (SaveMessage & { tone: "warning" });

/** Creation has its own dialog. A newer edit needs a persistent inline warning. */
export function savePresentation(feedback: SaveFeedback | null, route: string, existingProject: boolean) {
  if (!feedback || feedback.route !== route) return { notice: null, inline: "", tone: null };
  if (!existingProject || feedback.tone === "warning") {
    return { notice: null, inline: feedback.message, tone: feedback.tone };
  }
  return { notice: feedback, inline: "", tone: feedback.tone };
}

/** Expiring a transient notice never changes the receipt, retry or support actions. */
export function scheduleNoticeExpiry(notice: MapSaveNoticeData, dismiss: (notice: MapSaveNoticeData) => void) {
  const timer = setTimeout(() => dismiss(notice), notice.tone === "success" ? 3000 : 5000);
  return () => clearTimeout(timer);
}
