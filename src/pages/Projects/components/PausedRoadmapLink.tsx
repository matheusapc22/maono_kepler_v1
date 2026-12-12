import { useBoardNavigation } from "./roadmap-board-navigation";
import RoadmapBoardWorkspace from "./RoadmapBoardWorkspace";

// The session selector only lists active organizations. This independent
// read-only route must never select an organization or mount its Gantt.
export default function PausedRoadmapLink({ onExit }: { onExit: () => void }) {
  const { link, navigate } = useBoardNavigation();
  if (!link) return null;
  return <RoadmapBoardWorkspace link={link} allowed={link.org > 0 && link.plan > 0}
    pausedOnly renderTask={() => null}
    navigate={(target, replace) => {
      navigate(target, replace);
      if (!target) onExit();
    }} />;
}
