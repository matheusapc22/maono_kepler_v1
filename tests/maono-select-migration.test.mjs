import { restoreTicketOptionalProgressiveLoading } from "./helpers/ticket-optional-progressive-preservation.mjs";
import { restoreAdminProjectsProgressiveLoading } from "./helpers/admin-projects-progressive-preservation.mjs";
import { restoreTicketDocumentsProgressiveLoading } from "./helpers/ticket-docs-progressive-preservation.mjs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { restoreLimitsPlansLoading } from "./helpers/projects-loading-preservation.mjs";
import { restoreMaonoSelect, maonoSelectDeclarations } from "./helpers/maono-select-preservation.mjs";
import { assertUsersAccessPreserved } from "./helpers/users-access-preservation.mjs";
import { restoreLintModuleExtraction } from "./helpers/lint-module-extraction-preservation.mjs";
const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
// Reverse the exact IBGE delta before checking both historical hashes. Any
// change inside a delta fails the one-match assertion, any change outside
// it still has to pass the original consumer and JSX fingerprints.
const ibgePanel = JSON.parse(read("tests/fixtures/maono-ibge-panel-preservation.json"));
assert.equal(ibgePanel.base, "839b8acd948344d5951e8d7c62e25232fdaa12f4");
const nationalPanel = JSON.parse(read("tests/fixtures/maono-biblioteca-national-preservation.json"));
assert.equal(nationalPanel.base,"b486b56672241f091c7225e3bd09279255f40388");
function restoreNationalPanel(path, source) {
  for(const {before,after} of [...(nationalPanel.changes[path]??[])].reverse()) {
    assert.equal(source.split(after).length,2,"exact national panel delta: "+path);
    source=source.replace(after,()=>before);
  }
  return source;
}
function restoreIbgePanel(path, source) {
  for (const { before, after } of [...(ibgePanel.changes[path] ?? [])].reverse()) {
    assert.equal(source.split(after).length, 2, "exact IBGE panel change in " + path + " · " + after.trim().slice(0, 60));
    source = source.replace(after, () => before);
  }
  return source;
}
const managerPath = "src/components/access/OrganizationPermissionManager.tsx";

// Reverse only the two reviewed E1-B additions before checking the original digest.
function restoreStrategySelector(source) {
  const guard = `        .filter((code) => code !== "roadmap.strategy.edit" ||
          (governance?.mode === "super_admin" && target?.role === "admin"))
`;
  const dependencies = "[governance, grantPermissions, selectedPermissions, target]";
  for (const fragment of [guard, dependencies]) {
    assert.equal(source.split(fragment).length, 2, "expected exactly one " + fragment);
  }
  return source.replace(guard, "").replace(dependencies, "[governance, grantPermissions, selectedPermissions]");
}

test("OrganizationPermissionManager restricts strategy options to Super Admin managing an Admin", () => {
  const source = read(managerPath);
  const match = source.match(/const accessOptions = (useMemo\([\s\S]*?\n  \));/);
  assert.ok(match, "accessOptions memo");
  const strategy = "roadmap.strategy.edit";
  const ordinary = "projects.read";
  function options(mode, target, grant = true, selected = false, allowed = true) {
    return Array.from(runInNewContext(match[1], {
      governance: { mode, allowedPermissions: allowed ? [ordinary, strategy] : [ordinary] },
      target,
      grantPermissions: new Set(grant ? [ordinary, strategy] : [ordinary]),
      selectedPermissions: selected ? [strategy] : [],
      accessFromCode: code => code,
      useMemo: compute => compute(),
    }));
  }
  const admin = { role: "admin" };
  assert.deepEqual(options("super_admin", admin), [ordinary, strategy]);
  assert.deepEqual(options("super_admin", admin, false, true), [ordinary, strategy]);
  assert.deepEqual(options("super_admin", admin, false), [ordinary]);
  assert.deepEqual(options("super_admin", admin, true, true, false), [ordinary]);
  assert.deepEqual(options("organization", admin, true, true), [ordinary]);
  assert.deepEqual(options("super_admin", { role: "viewer" }, true, true), [ordinary]);
  assert.deepEqual(options("super_admin", null), [ordinary]);
});

// These consumers were migrated mechanically from merged PR #221, be531dea.
// Hashing the reversed presentation extraction protects all option/API/permission
// logic, rather than accepting altered business logic as a visual change.
const consumers = {
  [managerPath]: {
    restore: restoreStrategySelector,
    "sha256": "498d20d17f6d62471665697ea09c7a789d2788829ecac0256d4847e39518dc51",
    "controls": 1
  },
  "src/components/access/ProjectMapAccessManager.tsx": {
    "sha256": "6097d9f35e5a2240082ce148135f60a74dd91e6d23e338a413ead0b8ba3f68a7",
    "controls": 1
  },
  "src/pages/Kepler/change-requests/PointFromPinWorkflow.tsx": {
    "sha256": "fe1dfb493cbdd2434dbb53d890029842280b440548c092c137d184fe6231643e",
    "controls": 1
  },
  "src/pages/Kepler/change-requests/EditorRequestInboxPage.tsx": {
    "sha256": "35cb81c44d8ff3be73d94e75f3377c9a98931bcec283ae19b42f00eef027969d",
    "controls": 1
  },
  "src/pages/Kepler/components/map-overlay/IsochroneDialog.tsx": {
    "sha256": "af99e3d5b4219a7de0b5aeb55d8a8958980855c74d8e5bee762aae9a38b357ee",
    "controls": 1
  },
  "src/pages/Kepler/components/map-overlay/BufferDialog.tsx": {
    "sha256": "b5ebd1548165b682d1099370f949f0faf6949680da20598422e44982440b7a6c",
    "controls": 1
  },
  "src/pages/Kepler/components/maono-layer-panel/LayerStyleEditor.tsx": {
    "sha256": "25584a5d1825effcc7974527838cbc4a8a500d6e2f2818d563d32917f2e105f2",
    // Visual Maõno: refreshed approved presentation; selector subtrees stay pinned to d3c9377.
    "selectorsSha256": "8fcdf5023ac94f16a5cda3ac55dabf42bb8e1020d02d7eacab754dd6e9d68590",
    "controls": 6
  },
  "src/pages/Kepler/components/maono-layer-panel/FilterDetailView.tsx": {
    "sha256": "6b7f755c2c41acba11c8e59698baff0b447a097a83d70d8fe07828e1f2f0890f",
    // Visual Maõno: refreshed approved presentation; selector subtrees stay pinned to d3c9377.
    "selectorsSha256": "79bc2e4f74993deb2cc976613e69e3e7cab759e50db091968eaadc7b5f822978",
    "controls": 2
  },
  "src/pages/Kepler/components/maono-layer-panel/FilterPanel.tsx": {
    "sha256": "515144b5ad886a9e26d0388a3ad8c0ab3a12790d0dc6f5b8452956e8dfbc54fd",
    // Visual Maõno: refreshed approved presentation; selector subtrees stay pinned to d3c9377.
    "selectorsSha256": "816a0ca12b00109b6ecc139ce8de3a4100157993a262eb3fcb19e3c0965ce816",
    "controls": 2
  },
  "src/pages/Kepler/components/maono-layer-panel/LayerInspector.tsx": {
    "sha256": "2373e603649095e7734f7701f78618d65a86fab0fc283e1ff41022d42792adac",
    // Visual Maõno: refreshed approved presentation; selector subtrees stay pinned to d3c9377.
    "selectorsSha256": "ef02702919fe882155a8c9ad36b7b2eb7739831507a51c21e82561dbb9af7e09",
    "controls": 2
  },
  "src/pages/Admin/components/AdminUserManagerLegacy.tsx": {
    "sha256": "462709164e8995dbc10d4e3d36a5bff127076aee7ad6c1dc4acc5a97b7a17bc7",
    "controls": 7
  },
  "src/pages/Projects/components/DocumentsSection.tsx": {
    "sha256": "736bc1aba68b30ffd0250ccea8f69e70b3a488e6e4e12d4f0b2d4b276814b627",
    "controls": 4
  },
  "src/pages/Projects/components/ExportsSection.tsx": {
    "sha256": "bb2c5590c57393121c57163ae006c2a7f5ce2eada286e68595912b132a6b33a6",
    "controls": 2
  },
  "src/pages/Projects/components/LimitsPlansSection.tsx": {
    "sha256": "47987125e6dc7c86e1adf810f3325c8a5b905659f8724d5242596b4eb0564042",
    "restore": restoreLimitsPlansLoading,
    "controls": 2
  },
  "src/pages/Projects/components/UsersAccessOverviewSection.tsx": {
    // This redesigned consumer has an independent pre-redesign AST/byte
    // contract. Every other consumer keeps its original full-source hash.
    "preserve": assertUsersAccessPreserved,
    "controls": 2
  },
  "src/pages/Projects/components/TicketCasesPanel.tsx": {
    "sha256": "6ec988b4cc92af1e3ed9946324060cb8a11d96f8985bd98bdb661b4b5b90353f",
    "controls": 9
  },
  "src/pages/Projects/components/DocumentsPagination.tsx": {
    "sha256": "96dc634f2c1398991796515cd4216be286ebf20dcd45f068852f5154c0a216f9",
    "controls": 1
  },
  "src/pages/Projects/components/TicketExportsPanel.tsx": {
    "sha256": "e1312562f90f646b6f25e4bac7ec82cdfded3e70c9349d15fe727ab0f3619103",
    "controls": 3
  },
  "src/pages/Projects/components/TicketSlaPanel.tsx": {
    "selectorsSha256": "db0c7b99cbe1ff24e6a4ddc9df5feec97fc2682df12264b18a2bec655249477d",
    preserve(source) {
      assert.match(source, /canManage && !uncertain && !unknown && <details/);
      assert.match(source, /if \(writing\.current \|\| !canManage\) return;/);
      assert.match(source, /command\(url, \{ expectedVersion: data\.assignmentVersion, cycle: data\.currentCycle, policyVersion: Number\(selected\), reason \}\)/);
    },
    "controls": 1
  },
  "src/pages/Projects/components/TicketTriageFields.tsx": {
    "sha256": "ac5b7f62ed53b4097fab4a8a0d5cf7ca2830a62beebafd3ac36f65270ff862c1",
    restore(source) {
      const report = source.slice(source.indexOf("export function TicketIntakeSummary"), source.indexOf("export function TicketTriageSummary"));
      assert.equal(createHash("sha256").update(report).digest("hex"), "49d73b74a2234e437f0fc09657bb337973998562204ee25c29c98631905cc8a2");
      return source.replace(report, "")
        .replace('import { CATEGORY_LABELS, PRIORITY_LABELS, type Ticket, type TicketDemandNature, type TicketPerson }', 'import type { Ticket, TicketDemandNature, TicketPerson }')
        .replace('"Aguardando triagem"', '"Classificação pendente"')
        .replace('!ticket.requestIntake && ticket.triageSource', 'ticket.triageSource');
    },
    "controls": 3
  },
  "src/pages/Projects/components/TicketKnowledgePanel.tsx": {
    "sha256": "6e743ee4910dbd2342344a34aa8bed88bd7bb0b5e4488ed2ee7f8cc444019e13",
    "controls": 5
  },
  "src/pages/Projects/components/TicketDetailDrawer.tsx": {
    // All four selectors are unchanged from 79a3869. The save contract is in ticket-document-progressive-preservation.
    "selectorsSha256": "5c7075bb773314d7afa8104ff65c315ff674546004d746a002b796a16e3c0127",
    preserve(source) {
      assert.match(source, /canManage && editor &&/);
      assert.match(source, /!lifecycleEnabled \? <label>\s*<span>Situação<\/span>\s*<MaonoSelect/);
    },
    "controls": 4
  },
  "src/pages/Projects/components/NewTicketPopover.tsx": {
    // The creation flow changed. Its three legacy selectors remain byte-identical to ff11245.
    "sha256": "9a866f3e0d2632184c826c3fd4941ef26a9468a0060404a0d8a31d60d8166394",
    "selectorsSha256": "dc15fb779512c1663a4d1b4155203635e0b5a3c7c73d6c9b830d7a0e54175c0a",
    "controls": 3
  },
  "src/pages/Projects/components/TicketFeedbackPanel.tsx": {
    "sha256": "58efe5a5af0e85e28e3639e50d34c4fc6d1e9fcf7753fac80952b1e2b2313b47",
    "controls": 3
  },
  "src/pages/Projects/components/TicketChanges.tsx": {
    "selectorsSha256": "69dc049b8431f4443daf2b74b3c6eec0f0501385fd1c904ace4b0aeef16f0981",
    preserve(source) {
      assert.match(source, /const locked = busy \|\| uncertain \|\| loading;/);
      assert.match(source, /canManage && enabled && <details[\s\S]*?isSuperAdmin \? <fieldset disabled=\{locked\}>[\s\S]*?<MaonoSelect value=\{domain\}/);
      assert.match(source, /command\(\{ action: "create", domain, title, proposal \}\)/);
    },
    "controls": 1
  },
  "src/pages/Projects/components/ProjectPagesUi.tsx": {
    "sha256": "615271618e0472efab5f398a4a92cb70bacc0de93325f46c53af3d655bd011e1",
    "controls": 3
  },
  "src/pages/Projects/components/TicketLifecyclePanel.tsx": {
    "sha256": "ab5c95d8a4a77adbe141425337b895b14ef7d6ed08491cbd4acd8ee25d34647a",
    restore(source) {
      return source.replace(`{canManage && ticket.status === "closed" && ticket.requestIntake && ticket.needsTriage ? (
      <p className="ticket-lifecycle-help">Classifique o chamado antes de reabri-lo.</p>
    ) : canManage ?`, "{canManage ?");
    },
    "controls": 4
  }
};
for (const [path, contract] of Object.entries(consumers)) {
  test(`shared selector preserves all consumer logic: ${path}`, () => {
    const actual = read(path);
    assert.equal((actual.match(/<MaonoSelect\b/g) || []).length, contract.controls);
    const source = restoreAdminProjectsProgressiveLoading(path, restoreTicketDocumentsProgressiveLoading(path, restoreTicketOptionalProgressiveLoading(path, restoreLintModuleExtraction(path, restoreIbgePanel(path, restoreNationalPanel(path, actual))))));
    if (contract.selectorsSha256) assert.equal(createHash("sha256").update(maonoSelectDeclarations(source)).digest("hex"), contract.selectorsSha256);
    if (contract.preserve) contract.preserve(source);
    else assert.equal(createHash("sha256").update(restoreMaonoSelect(contract.restore ? contract.restore(source) : source)).digest("hex"), contract.sha256);
  });
}
test("IBGE labels preserve field keys and the sector dataset cannot be rebound to a local layer", () => {
  const panel = "src/pages/Kepler/components/maono-layer-panel/";
  assert.match(maonoSelectDeclarations(read(panel + "LayerStyleEditor.tsx")),
    /value=\{candidate\.name\}>\s*\{sectorLabels \? sectorField\(candidate\.name\)\?\.label : candidate\.name\}/);
  assert.match(maonoSelectDeclarations(read(panel + "FilterPanel.tsx")),
    /value=\{field\.name\}>\s*\{addDatasetId === remoteId \? sectorField\(field\.name\)\?\.label : field\.name\}/);
  assert.match(maonoSelectDeclarations(read(panel + "LayerInspector.tsx")),
    /datasets\.filter\(\(candidate\) => candidate\.id !== IBGE_ID\)\.map/);
  assert.match(read(panel + "FilterDetailView.tsx"), /canEdit && !remote \? \(\s*<div className="maono-filter-binding">/);
});
function files(directory) {
  return readdirSync(new URL(directory, root), { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
}
test("all runtime native single-select declarations use the shared branded component", () => {
  const native = files("src").filter(path => path.endsWith(".tsx") && /<select\b/.test(read(path)));
  assert.deepEqual(native.sort(), ["src/components/selection/MaonoSelect.tsx", "src/pages/AdminFiles.tsx"]);
  // AdminFiles is retained only as an old test fixture. It has no runtime import.
  const runtime = files("src").filter(path => /\.(tsx?|jsx?)$/.test(path) && path !== "src/pages/AdminFiles.tsx");
  assert.ok(runtime.every(path => !/from ["'][^"']*AdminFiles["']/.test(read(path))));
});
test("the shared control retains native forms, branded DOM popup and no business side effects", () => {
  const source = read("src/components/selection/MaonoSelect.tsx");
  assert.match(source, /forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>/);
  assert.match(source, /<select \{\.\.\.props\}/);
  assert.match(source, /select\.dispatchEvent\(new Event\("change", \{ bubbles: true \}\)\)/);
  assert.match(source, /createPortal\(/);
  assert.match(source, /popover="manual" role="listbox"/);
  assert.match(source, /aria-activedescendant/);
  assert.match(source, /select\.form\?\.addEventListener\("reset"/);
  assert.doesNotMatch(source, /\bfetch\(|localStorage|sessionStorage|window\.alert/);
  const css = read("src/components/selection/maono-select.css");
  assert.match(css, /transform-origin: center/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /forced-colors/);
  assert.match(css, /pointer: coarse/);
});


test("the known fallback white styles cannot override migrated controls in standalone shells", () => {
  const css = read("src/components/selection/maono-select.css");
  assert.match(css, /#root > :is\(\.maono-admin-page, \.maono-editor-inbox, \.maono-review-page\) \.maono-select > select\[data-maono-select\]/);
  assert.match(css, /-webkit-text-fill-color: currentColor !important/);
  assert.match(css, /#root \.maono-admin-page \.admin-user-filters input/);
  // The new Admin workspace owns its styles; legacy standalone shells still
  // receive the same fallback declarations and migrated-control protection.
  assert.match(read("src/fallback-ui-styles.ts"), /#root > main:not\(\.maono-login-page, \.mm-projects-page, \.maono-admin-workspace\)/);
});
