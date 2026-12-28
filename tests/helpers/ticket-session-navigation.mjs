import { restorePanelNavigation } from './roadmap-panel-preservation.mjs';
import { restoreSectionSession } from './section-session-preservation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Undo only this navigation change before checking the older independent
// layout and loading baselines. Keep their hashes and mutation tests intact.
const fixture = JSON.parse(readFileSync(new URL('../fixtures/ticket-session-navigation.json', import.meta.url), 'utf8'));
assert.equal(fixture.base, 'f4fd5433be2089ebe9e1e66587aa7935ef5192b1');
export function restoreRoadmapNavigation(path, source) {
  if (path === 'src/pages/Projects.tsx') {
    source = restorePanelNavigation(path, source);
    // Only the reviewed read-only E2 entry may precede the existing organization gate.
    const entry = `            {directRoadmap && (!activeOrganization || directRoadmap.org !== Number(activeOrganization.id)) ?
              <PausedRoadmapLink key={JSON.stringify([user?.id, activeOrganizationId, directRoadmap.org, directRoadmap.plan])}
                onExit={() => setSidebarSection("all")} /> :
            !activeOrganization`;
    assert.equal(source.split(entry).length - 1, 1, 'exact E2 paused entry');
    source = source.replace(entry, '            {!activeOrganization');
    for (const line of [
      'import { useRoadmapLinkSection } from "./Projects/components/roadmap-board-navigation";\n',
      'import PausedRoadmapLink from "./Projects/components/PausedRoadmapLink";\n',
      '  const directRoadmap = useRoadmapLinkSection(setSidebarSection, sidebarSection, organizationTransitionPending);\n',
    ]) {
      assert.equal(source.split(line).length - 1, 1, 'exact E2 deep link integration');
      source = source.replace(line, '');
    }
  }
  return source;
}

export function restoreTicketSessionNavigation(path, source) {
  source = restoreSectionSession(path, restoreRoadmapNavigation(path, source));
  for (const { before, after } of [...(fixture.changes[path] ?? [])].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact session navigation change: ${path}`);
    source = source.replace(after, () => before);
  }
  return source;
}
