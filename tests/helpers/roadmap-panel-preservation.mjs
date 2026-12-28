import assert from 'node:assert/strict';

// Only the exact P1 navigation hunks over Central and project trash. No digest changes.
const integration = {
  "src/pages/Projects.tsx": [
    {
      "before": "",
      "after": "import { RoadmapPanel } from \"./RoadmapPanel/RoadmapPanel\";\nimport { usePanelAccess } from \"./RoadmapPanel/access\";\n"
    },
    {
      "before": "",
      "after": "    roadmapPanel: \"Roadmaps consolidados\",\n"
    },
    {
      "before": "    useState<ProjectSidebarSection>(() => isTicketLink(new URL(window.location.href)) ? \"requests\" : \"all\");\n",
      "after": "    useState<ProjectSidebarSection>(() => isTicketLink(new URL(window.location.href)) ? \"requests\" : new URLSearchParams(window.location.search).get(\"panel\") === \"1\" ? \"roadmapPanel\" : \"all\");\n"
    },
    {
      "before": "",
      "after": "  const panelRevision = usePanelAccess(false,\n    !organizationTransitionActive && authenticated && user?.role === \"admin\" ? String(user.id) : \"\",\n    activeOrganizationKey, sidebarSection === \"roadmapPanel\");\n  useEffect(() => {\n    const restorePanel = () => {\n      if (!isTicketLink(new URL(window.location.href)) && new URLSearchParams(window.location.search).get(\"panel\") === \"1\") setSidebarSection(\"roadmapPanel\");\n      else if (currentSidebarSectionRef.current === \"roadmapPanel\") setSidebarSection(\"all\");\n    };\n    window.addEventListener(\"popstate\", restorePanel);\n    return () => window.removeEventListener(\"popstate\", restorePanel);\n  }, []);\n"
    },
    {
      "before": "",
      "after": "    if (currentSidebarSectionRef.current === \"roadmapPanel\") navigate(\"/projects\", { replace: true });\n"
    },
    {
      "before": "",
      "after": "          panelAvailable={Boolean(panelRevision)}\n"
    },
    {
      "before": "",
      "after": "            if (next === \"roadmapPanel\" || sidebarSection === \"roadmapPanel\") {\n              navigate(next === \"roadmapPanel\" ? \"/projects?panel=1\" : \"/projects\");\n              setSidebarSection(next);\n              setProjectActionError(null);\n              return;\n            }\n"
    },
    {
      "before": "            {directRoadmap && (!activeOrganization || directRoadmap.org !== Number(activeOrganization.id)) ?\n",
      "after": "            {sidebarSection === \"roadmapPanel\" ?\n              <RoadmapPanel key={JSON.stringify([user?.id,activeOrganizationKey])} revision={panelRevision} /> :\n            directRoadmap && (!activeOrganization || directRoadmap.org !== Number(activeOrganization.id)) ?\n"
    }
  ],
  "src/pages/Admin.tsx": [
    {
      "before": "type AdminSection = \"overview\" | \"organizations\" | \"users\" | \"projects\" | \"requests\" | \"audit\" | \"system\";\n",
      "after": "import { GlobalPanel } from \"./RoadmapPanel/RoadmapPanel\";\nimport PanelAccess from \"./RoadmapPanel/PanelAccess\";\n\ntype AdminSection = \"roadmapPanel\" | \"roadmapAccess\" | \"overview\" | \"organizations\" | \"users\" | \"projects\" | \"requests\" | \"audit\" | \"system\";\n"
    },
    {
      "before": "",
      "after": "    roadmapPanel: \"Roadmaps consolidados\",\n    roadmapAccess: \"Acessos ao painel de Roadmaps\",\n"
    },
    {
      "before": "",
      "after": "    { section: \"roadmapPanel\", label: \"Roadmaps consolidados\", icon: \"dashboard\" },\n    { section: \"roadmapAccess\", label: \"Acessos ao painel\", icon: \"users\" },\n"
    },
    {
      "before": "",
      "after": "    if (section === \"roadmapPanel\") return <GlobalPanel actor={String(user?.id)} />;\n    if (section === \"roadmapAccess\") return <PanelAccess />;\n"
    }
  ],
  "src/pages/ProjectsSidebar.tsx": [
    {
      "before": "",
      "after": "  | \"roadmapPanel\"\n"
    },
    {
      "before": "",
      "after": "  panelAvailable?: boolean;\n"
    },
    {
      "before": "",
      "after": "        { key: \"roadmapPanel\", label: \"Roadmaps consolidados\", icon: \"▥\" },\n"
    },
    {
      "before": "",
      "after": "  panelAvailable,\n"
    },
    {
      "before": "          canShowItem(user, item, permissionContext),\n",
      "after": "          (item.key !== \"roadmapPanel\" || panelAvailable === true) && canShowItem(user, item, permissionContext),\n"
    },
    {
      "before": "  }, [activeProjectsCount, permissionContext, user]);\n",
      "after": "  }, [activeProjectsCount, permissionContext, user, panelAvailable]);\n"
    }
  ]
};

export function restorePanelNavigation(path, source) {
  for (const { before, after } of integration[path] ?? []) {
    assert.equal(source.split(after).length, 2, 'exact P1 navigation: ' + path);
    source = source.replace(after, before);
  }
  return source;
}
