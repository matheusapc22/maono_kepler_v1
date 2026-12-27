import { restoreProjectTrashVisibility } from './helpers/project-trash-visibility-preservation.mjs';
import { restoreAdminProjectsProgressiveLoading } from "./helpers/admin-projects-progressive-preservation.mjs";
import { restoreLintModuleExtraction } from './helpers/lint-module-extraction-preservation.mjs';
import { restoreApprovedThumbnailReliability } from "./helpers/project-thumbnail-preservation.mjs";
import { restoreTicketDocumentsProgressiveLoading } from "./helpers/ticket-docs-progressive-preservation.mjs";
import { restoreMaonoSelect } from "./helpers/maono-select-preservation.mjs";
import { restoreApprovedDocumentHelperRemoval } from "./helpers/document-helper-preservation.mjs";
import { restoreTicketVisualExtraction } from './helpers/ticket-visual-preservation.mjs';
import { restoreTicketRefreshFocusStyles } from './helpers/ticket-refresh-focus-preservation.mjs';
import { normalizeProjectInstant, projectEventTimes } from "../functions/_lib/project-instant.js";
import { serializePublicProjectMetadata } from "../functions/_lib/project-service.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {fileURLToPath} from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { build } from 'esbuild';
import postcss from 'postcss';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g,'\n');
const datesBundle = await build({
  entryPoints: [fileURLToPath(new URL("src/pages/Projects/components/project-date.ts", root))],
  platform: "node", format: "esm", bundle: true, write: false,
});
const { formatMetadataDate, formatAbsoluteProjectDate, parseProjectDate } = await import(
  'data:text/javascript;base64,' + Buffer.from(datesBundle.outputFiles[0].contents).toString("base64")
);

test("TZ-01 | o SQL UTC de Projetos chega ao painel e ao card no horário de Brasília", () => {
  const value = "2026-12-14 20:29:00";
  const metadata = serializePublicProjectMetadata({ created_at: value, updated_at: value });
  const dto = projectEventTimes(metadata);
  assert.deepEqual(Object.keys(dto), ["createdAt", "updatedAt"]);
  assert.equal(metadata.createdAt, value);
  assert.equal(dto.createdAt, "2026-12-14T20:29:00Z");
  assert.equal(dto.updatedAt, dto.createdAt);
  assert.match(formatMetadataDate(dto.createdAt), /14.*dez.*2026.*17:29/);
  assert.equal(formatMetadataDate(value), formatMetadataDate(dto.updatedAt));
  assert.equal(formatAbsoluteProjectDate(parseProjectDate(value)), "14/12/2026, 17:29");
});

test("TZ-02 | preservar instante, deslocamento aplicado uma vez e precisão original", () => {
  for (const [value, expected] of [
    ["2026-12-14T20:29:00Z", "2026-12-14T20:29:00Z"],
    ["2026-12-14T17:29:00-03:00", "2026-12-14T20:29:00Z"],
    ["2026-12-15T01:59:00.000000001+05:30", "2026-12-14T20:29:00.000000001Z"],
    ["2026-12-14 20:29:00.1200", "2026-12-14T20:29:00.1200Z"],
    ["2026-12-14T20:29Z", "2026-12-14T20:29:00Z"],
  ]) {
    assert.equal(normalizeProjectInstant(value), expected);
    assert.equal(normalizeProjectInstant(expected), expected);
    assert.match(formatMetadataDate(value), /14.*dez.*2026.*17:29/);
  }
});

test("TZ-04 | viradas de dia, ano, ano bissexto e horário de verão histórico", () => {
  for (const [input, expected] of [
    ["2026-12-15T01:15:00Z", "14/12/2026, 22:15"],
    ["2027-01-01T01:15:00Z", "31/12/2026, 22:15"],
    ["2024-02-29T05:00:00Z", "29/02/2024, 02:00"],
    ["2018-12-15T20:29:00Z", "15/12/2018, 18:29"],
  ]) {
    assert.equal(formatAbsoluteProjectDate(parseProjectDate(input)), expected);
  }
});

test("TZ-05 | valores ausentes, ambíguos ou impossíveis não viram datas", () => {
  for (const input of [
    undefined, null, "", " ", 0, {}, "Invalid Date", "2026-02-29 01:15:00",
    "2026-02-30T20:29:00Z", "2026-12-14T24:00:00Z", "2026-04-31T08:00:00-03:00",
    "2026-12-14T20:29:00", "2026-12-14T17:29:00+24:00", "2026-12-14 20:60:00",
    "2026-12-14T17:29:00-03:60", "2026-12-14T17:29:00ZZ",
  ]) {
    assert.equal(normalizeProjectInstant(input), undefined);
    assert.equal(parseProjectDate(input), null);
    assert.equal(formatMetadataDate(input), "Não informado");
  }
});

test("TZ-06 | a data civil de planejamento fica fora do normalizador de instantes", () => {
  assert.equal(normalizeProjectInstant("2026-12-14"), undefined);
  assert.equal(parseProjectDate("2026-12-14"), null);
  assert.equal(formatMetadataDate("2026-12-14"), "Não informado");
});

const original = 'ba304ea3875dee6ed33bae1993b1bb247c9e0860';
const hasOriginal = spawnSync('git', ['cat-file', '-e', `${original}^{commit}`], { cwd: root, stdio: 'ignore' }).status === 0;
const requireOriginal = process.env.PROJECT_PAGES_REQUIRE_BASELINE === '1';
if (!hasOriginal) console.info('Original project-pages Git commit is unavailable in this checkout; every current-source SHA-256 is still enforced. The dedicated full-fetch workflow requires the original too.');
test('original Git baseline is available when the strict preservation gate requires it', () => {
  assert.ok(!requireOriginal || hasOriginal, `Missing required original commit ${original}; fetch full history before the strict gate.`);
});
// These hashes were recorded from the approved original before the redesign.
// Verify against both the pinned Git source and the working tree, not a new snapshot.
const preserved = {
  'functions/_lib/project-list.js': '2b23b69507d662c601f84ee8a86894958fb0559e30798c0ff3ac1acb2d209dbf',
  'src/pages/Projects/components/ProjectMapPlaceholder.tsx': 'f260981d2747ffb34f0460b983f3390e35835df1053cd52c6aabee8367cd9380',
  'src/pages/Projects/components/project-preview-presentation.mjs': '7bf63da2c68166c6471d7c609c2439d3a79c50e0f943800d8ef238834c3689a4',
  'src/pages/Projects/components/DocumentsSection.css': '63e76b77979cc356f9512e8e94e8a8ab4708320fea13b17d874168c14e6a2a1d',
  'src/pages/Projects/components/DocumentsSection.tsx': '3ba808d43d1883ec83a9c63a76e7b3c1d608dd8d62ca9d12f3ffa31adf9fc37a',
  'src/pages/Projects/components/project-cards.css': '46b441eb5242b3b78e8de8f2a077dead9a9c3a671dfeb0fb6e2e49a7602bf44c',
  'src/pages/Projects/components/project-card-utils.ts': 'cb69b125c61dc8204f5876c63aa8f3698289a100e7cf2db235b1f849083479c7',
  'src/pages/Projects/components/ProjectMetadataPanel.tsx': '2f49b53dd47e8e9540b027febab2fb6394b0905c8008905edb4a7632c630dbb8',
  'src/pages/Projects/maono-card-list-accent.css': 'aa117f523564c51956d5d683c00a38389ab1672ed8d3aadd11a82d49336dbd69',
  'src/pages/Projects/projects-api.ts': '658b7edb0a98434bbaade6eed1c8a582d5fe73c0397b079967e9bf48e7d5b0a9',
  'functions/api/projects/recent.js': '5899804a88b2cb49f0ae66cc607a3285f0890c5dcb048c592777689b5f176b44',
  'functions/api/projects/favorites.js': '865f51ebd6921535e23176d29672bf5b63cba98520eaa8fa1ff46d4afcb69cbd',
};
const sha256 = text => createHash('sha256').update(text).digest('hex');
// RF-20 replaces the entire drawer. Pin its replacement byte for byte even
// in shallow CI. With history, also prove that the pre-modal panel differs
// from the original above only by the independently reviewed instant fix.
const panelPath = 'src/pages/Projects/components/ProjectMetadataPanel.tsx';
const preModalCommit = 'edd50c749b9cecfb91cee14028e2e2749a29d329';
const originalModalCommit = '91635aeed8fae8bb8139b577e6d3ac3ca579925a';
const originalModalSha256 = 'f7153c2152141dc9d9bf62b3b7b15392b41038431cdceafbd296260d6891f7d9';
const modalSha256 = 'bcc2787a67ed5ad0a306c969797eeb7d67a6043c4c57c85a2af1717738943c41';
// The later requested Documents cleanup removes only the decorative title icon.
// Reverse those exact edits before checking the independently pinned original hash.
function restoreApprovedDocumentTitleDelta(path, source) {
  if (path.endsWith('/DocumentsSection.tsx')) {
    const title = '<div className="mm-docs-heading"><div>';
    assert.equal(source.split(title).length - 1, 2, 'both approved title variants remain icon-free');
    return source.replaceAll(title, '<div className="mm-docs-heading"><DocumentIcon name="folder" /><div>');
  }
  if (path.endsWith('/DocumentsSection.css')) {
    const heading = '.mm-docs .mm-docs-heading { min-width: 0; }\n';
    const mobile = '@container (max-width: 560px) {\n  .mm-docs .mm-docs-folder-grid';
    assert.equal(source.split(heading).length - 1, 1);
    assert.equal(source.split(mobile).length - 1, 1);
    assert.ok(!source.includes('.mm-docs-heading > .mm-docs-icon'));
    return source.replace(heading,
      '.mm-docs .mm-docs-heading { display: flex; align-items: center; gap: 18px; min-width: 0; }\n' +
      '.mm-docs .mm-docs-heading > .mm-docs-icon { width: 42px; height: 42px; color: var(--maono-accent-bright); }\n',
    ).replace(mobile,
      '@container (max-width: 560px) {\n' +
      '  .mm-docs .mm-docs-heading { align-items: flex-start; gap: 10px; }\n' +
      '  .mm-docs .mm-docs-heading > .mm-docs-icon { width: 30px; height: 30px; }\n' +
      '  .mm-docs .mm-docs-folder-grid',
    );
  }
  return source;
}
for (const [path, expected] of Object.entries(preserved)) {
  test(`preserves original source: ${path}`, () => {
    if (path === panelPath) {
      assert.equal(sha256(restoreProjectTrashVisibility(path, read(path))), modalSha256, 'RF-20 modal source differs from its reviewed revision');
    } else {
      assert.equal(sha256(restoreApprovedThumbnailReliability(path, restoreApprovedDocumentTitleDelta(path, restoreTicketVisualExtraction(path, restoreApprovedDocumentHelperRemoval(path, restoreMaonoSelect(restoreTicketDocumentsProgressiveLoading(path, restoreLintModuleExtraction(path, read(path))))))))), expected, 'only exact approved deltas may differ, including the separately authorized thumbnail reliability fix; unrelated presentation, metadata and endpoints stay unchanged');
    }
    if (hasOriginal) {
      const fromGit = execFileSync('git', ['show', `${original}:${path}`], { cwd: root, encoding: 'utf8' });
      assert.equal(sha256(fromGit), expected, 'pinned original is independently verified');
      if (path === panelPath) {
        const previous = execFileSync('git', ['show', `${preModalCommit}:${path}`], { cwd: root, encoding: 'utf8' });
        assert.equal(restoreApprovedThumbnailReliability(path, previous), fromGit, 'the pre-modal time delta remains exact');
        const originalModal = execFileSync('git', ['show', `${originalModalCommit}:${path}`], { cwd: root, encoding: 'utf8' });
        assert.equal(sha256(originalModal), originalModalSha256, 'original RF-20 modal is independently verified');
      }
    }
  });
}

test('thumbnail inverse rejects unrelated access changes and altered identity/error policies', () => {
  const utilsPath = 'src/pages/Projects/components/project-card-utils.ts';
  const presentationPath = 'src/pages/Projects/components/project-preview-presentation.mjs';
  const utils = read(utilsPath), presentation = read(presentationPath);
  const mutatedAccess = utils.replace('return "owner";', 'return "editor";');
  assert.notEqual(mutatedAccess, utils);
  assert.notEqual(sha256(restoreApprovedThumbnailReliability(utilsPath, mutatedAccess)), preserved[utilsPath]);
  assert.throws(() => restoreApprovedThumbnailReliability(utilsPath, utils.replace(': 0;', ': 1;')), assert.AssertionError);
  assert.throws(() => restoreApprovedThumbnailReliability(presentationPath, presentation.replace('      return "failed-neutral";', '      return "missing-neutral";')), assert.AssertionError);
});

const bundle = await build({ entryPoints: [fileURLToPath(new URL('src/pages/Projects/components/project-page-query.ts', root))], bundle: true, platform: 'node', format: 'esm', write: false });
const { filterAndSortProjects, projectPage, PROJECT_PAGE_COPY, DEFAULT_PROJECT_FILTERS } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const sample = Array.from({ length: 173 }, (_, i) => ({
  id: i + 1, name: `Projeto ${String(i + 1).padStart(3, '0')}`, slug: `projeto-${i + 1}`,
  description: i === 172 ? 'Marcador fora da primeira página' : 'Descrição', active: i % 3 !== 0,
  accessLevel: 'viewer', organizationId: 7, updatedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
}));
const filters = overrides => ({ ...DEFAULT_PROJECT_FILTERS, ...overrides });

test('exact approved copy and icons are shared by all three sections', () => {
  assert.deepEqual(Object.keys(PROJECT_PAGE_COPY), ['all', 'recent', 'favorites']);
  assert.deepEqual(Object.values(PROJECT_PAGE_COPY).map(item => [item.title, item.description, item.icon]), [
    ['Todos os Projetos', null, 'idea'],
    ['Recentes', null, 'clock'],
    ['Favoritos', null, 'star'],
  ]);
});

test('filters and sorts the full endpoint set before paging, without mutating input', () => {
  const before = structuredClone(sample);
  const filtered = filterAndSortProjects(sample, filters({ status: 'inactive', order: 'oldest' }));
  assert.equal(filtered.length, 58);
  assert.deepEqual(filtered.map(item => item.id), sample.filter(item => !item.active).map(item => item.id));
  assert.deepEqual(projectPage(filtered, 6, 10).items.map(item => item.id), filtered.slice(50).map(item => item.id));
  assert.equal(projectPage(filtered, 6, 10).total, 58);
  assert.deepEqual(sample, before);
  assert.notEqual(filtered, sample);
});

test('search trims/case-folds and preserves existing searchable sidebar fields', () => {
  for (const query of ['  PROJETO 173  ', 'projeto-173', 'marcador fora da primeira página']) {
    assert.deepEqual(filterAndSortProjects(sample, filters({ search: query })).map(item => item.id), [173]);
  }
  assert.equal(filterAndSortProjects(sample, filters({ search: 'viewer' })).length, 173);
  assert.equal(filterAndSortProjects(sample, filters({ search: 'sem resultado' })).length, 0);
});

test('active/inactive uses real active field, independent of favorite or save access', () => {
  const items = [
    { ...sample[0], id: 1, active: false, favorite: true, accessLevel: 'owner' },
    { ...sample[0], id: 2, active: true, favorite: false, accessLevel: 'viewer' },
    { ...sample[0], id: 3, active: undefined, favorite: true, accessLevel: 'editor' },
  ];
  assert.deepEqual(filterAndSortProjects(items, filters({ status: 'inactive' })).map(item => item.id), [1]);
  assert.deepEqual(filterAndSortProjects(items, filters({ status: 'active' })).map(item => item.id).sort(), [2, 3]);
});

test('ordering is deterministic with createdAt fallback, invalid dates last, and name/slug ties', () => {
  const items = [
    { ...sample[0], id: 1, name: 'B', updatedAt: '2026-01-02T00:00:00Z' },
    { ...sample[0], id: 2, name: 'A', updatedAt: '2026-01-02T00:00:00Z', slug: 'z' },
    { ...sample[0], id: 3, name: 'A', updatedAt: '2026-01-02T00:00:00Z', slug: 'a' },
    { ...sample[0], id: 4, name: 'Unknown', updatedAt: 'invalid' },
    { ...sample[0], id: 5, updatedAt: '', createdAt: '2026-01-01T00:00:00Z' },
  ];
  assert.deepEqual(filterAndSortProjects(items, filters({ order: 'recent' })).map(item => item.id), [3, 2, 1, 5, 4]);
  assert.deepEqual(filterAndSortProjects(items, filters({ order: 'oldest' })).map(item => item.id), [5, 3, 2, 1, 4]);
});

test('page size choices and true total remain correct through the last page', () => {
  for (const size of [10, 20, 50]) {
    const pageCount = Math.ceil(sample.length / size);
    const last = projectPage(sample, pageCount, size);
    assert.equal(last.total, 173); assert.equal(last.pageCount, pageCount);
    assert.equal(last.items.length, 173 - size * (pageCount - 1));
    assert.deepEqual(last.items, sample.slice(size * (pageCount - 1)));
    assert.equal(projectPage(sample, pageCount + 100, size).page, pageCount);
  }
  assert.equal(projectPage(sample, 1, 25).pageSize, 10);
});

test('empty, invalid pages and removing the only final-page item clamp before slicing', () => {
  assert.deepEqual(projectPage([], 9, 20), { items: [], total: 0, page: 1, pageCount: 1, pageSize: 20 });
  for (const invalid of [-3, 0, NaN]) assert.equal(projectPage(sample, invalid, 10).page, 1);
  assert.equal(projectPage(sample, 1.9, 10).page, 1);
  const page = projectPage(sample.slice(0, 10), 2, 10);
  assert.equal(page.page, 1); assert.equal(page.items.length, 10); assert.equal(page.total, 10);
});

test('new styles are scoped to project pages and only the grid container affects cards', () => {
  const css = read('src/pages/Projects/components/ProjectPages.css');
  const parsed = postcss.parse(css);
  parsed.walkRules(rule => {
    for (const selector of rule.selectors) assert.ok(/^\.mm-project-pages(?:[.#:[\s]|$)/.test(selector), selector);
    assert.ok(!rule.selector.includes('.mm-project-card'), 'no card internals restyled');
  });
  parsed.walkDecls(declaration => {
    assert.equal(Boolean(declaration.important), false, 'no !important scope escapes');
    assert.notEqual(declaration.prop, 'zoom');
    assert.ok(!/^--(?:project|maono)/.test(declaration.prop), 'no inherited card token edits');
  });
  assert.match(css, /@container project-pages/);
  for (const columns of [4, 3, 2]) assert.ok(css.includes(`repeat(${columns}, minmax(0, 1fr))`));
});

test('native accessible controls, footer live count and new-map permission wiring remain explicit', () => {
  const ui = read('src/pages/Projects/components/ProjectPagesUi.tsx');
  for (const token of ['aria-label="Caminho da página"', 'aria-label="Filtros de projetos"', 'Nome do projeto...', 'Todos os status', 'Mais recentes', 'Mais antigos', 'Limpar filtros', 'aria-label="Paginação dos projetos"', 'Itens por página', 'Exibindo {visibleCount}/{total}.', 'aria-current="page"', 'aria-live="polite"', 'canCreateMap ?', 'onClick={onNewMap}', 'to="/maps/new/create"', 'Novo Projeto']) assert.ok(ui.includes(token), token);
  const section = read('src/pages/Projects/components/ProjectsSection.tsx');
  assert.ok(section.includes('{section === "all" ? <ProjectPageFiltersForm\n'));
  assert.ok(section.includes('filterAndSortProjects(')); assert.ok(section.includes('projectPage('));
  for (const token of ['prepareProjectMapDestination(', 'subscribePreviewStatus(', '<ProjectMetadataPanel', 'onFavoriteToggle={onFavoriteToggle}', 'visibleProjects.map(']) assert.ok(section.includes(token), token);
  const shell = read('src/pages/Projects.tsx');
  assert.ok(shell.includes('key={`${activeOrganizationKey}:${sidebarSection}`}'), 'tab-local status and ordering reset when switching sections');
  for (const token of ['PERMISSION.PROJECT_CREATE', 'setProjectFavorite(', 'requestOrganizationKey !== activeOrganizationKeyRef.current']) assert.ok(shell.includes(token), token);
});

test('project footer consumes remaining main-column height without stretching cards or overlaying results', () => {
  const css = postcss.parse(read('src/pages/Projects/components/ProjectPages.css'));
  const declarations = selector => {
    const values = new Map();
    css.walkRules(rule => {
      if (rule.parent === css && rule.selectors.includes(selector)) {
        rule.walkDecls(declaration => values.set(declaration.prop, declaration.value));
      }
    });
    return values;
  };
  const main = declarations('.mm-project-pages');
  const content = declarations('.mm-project-pages > .mm-projects-content');
  const workspace = declarations('.mm-project-pages .mm-project-pages__workspace');
  for (const [name, styles] of [['main', main], ['content', content], ['workspace', workspace]]) {
    assert.equal(styles.get('display'), 'flex', `${name} provides the continuous flex column`);
    assert.equal(styles.get('flex-direction'), 'column', `${name} preserves natural vertical flow`);
  }
  assert.match(main.get('min-height'), /^100(?:d|s)?vh$/, 'main fills at least the viewport');
  assert.match(content.get('flex'), /^1\s+0\s+auto$/, 'content grows without shrinking its children');
  assert.match(workspace.get('flex'), /^1\s+0\s+auto$/, 'workspace receives the remaining column height');
  assert.equal(declarations('.mm-project-pages .mm-project-pages__workspace > *').get('flex-shrink'), '0');
  assert.equal(declarations('.mm-project-pages .mm-project-pages__grid').get('flex'), '0 0 auto', 'grid remains intrinsic-height');
  assert.equal(declarations('.mm-project-pages .mm-project-pages__footer').get('margin-top'), 'auto');
  css.walkRules(rule => {
    if (!rule.selectors.some(selector => selector.includes('.mm-project-pages__footer'))) return;
    rule.walkDecls('position', declaration => assert.ok(!['fixed', 'absolute', 'sticky'].includes(declaration.value), 'footer cannot cover cards or float over the page'));
  });
});

test('project footer removes only the decorative strip and preserves its layout footprint', () => {
  const css = postcss.parse(read('src/pages/Projects/components/ProjectPages.css'));
  const footer = css.nodes.find(node => node.type === 'rule' && node.selector === '.mm-project-pages .mm-project-pages__footer');
  assert.ok(footer);
  const declarations = Object.fromEntries(footer.nodes.filter(node => node.type === 'decl').map(node => [node.prop, node.value]));
  assert.equal(declarations.background, 'transparent', 'no dark panel fill behind the controls');
  assert.equal(declarations.border, '1px solid transparent', 'hide the outline without moving or resizing the controls');
  assert.equal(declarations.padding, '18px 20px');
  assert.equal(declarations.gap, '20px');
  assert.equal(declarations['margin-top'], 'auto');
  assert.equal(declarations['flex-wrap'], 'wrap');
});

test('base CTA keeps fallback desktop inset and mobile reset beneath density policy', () => {
  const css = postcss.parse(read('src/pages/Projects/components/ProjectPages.css'));
  const matches = [];
  css.walkRules(rule => {
    if (rule.selector !== '.mm-project-pages .mm-project-pages__new') return;
    rule.walkDecls('margin-inline-end', declaration => matches.push({ value: declaration.value, media: rule.parent.type === 'atrule' ? rule.parent.params : null }));
  });
  assert.deepEqual(matches, [
    { value: '32px', media: null },
    { value: '0', media: '(max-width: 760px)' },
  ]);
});

// Sidebar presentation is now explicitly in scope. Keep its item registry,
// icons, labels, hrefs, permission rules and count wiring independently pinned.
test('sidebar redesign preserves the original navigation and permission contract', () => {
  const sidebar = restoreAdminProjectsProgressiveLoading('src/pages/ProjectsSidebar.tsx', restoreLintModuleExtraction('src/pages/ProjectsSidebar.tsx', read('src/pages/ProjectsSidebar.tsx')));
  assert.equal(sha256(sidebar.split('function SectionTitle(')[0]), 'f9499bd8d0ee1dd8665914086f911ba48eae75ce21976ba781ab8e3782453d46');
  assert.match(sidebar, /active=\{section === sidebarSection\}/);
  assert.match(sidebar, /onSidebarSectionChange\(section\)/);
  assert.match(sidebar, /canShowItem\(user, item, permissionContext\)/);
  assert.match(sidebar, /to=\{item.href\}/);
  assert.match(sidebar, /onChange=\{\(event\) => onSearchQueryChange\(event.target.value\)\}/);
  assert.match(sidebar, /onSwitch=\{onOrganizationSwitch\}/);
  assert.match(sidebar, /aria-current=\{active \? "page" : undefined\}/);
  assert.match(sidebar, /title=\{expanded \? undefined : item.label\}/);
});

test('sidebar identity uses the real session role and keeps logout on its existing callback', () => {
  const sidebar = restoreAdminProjectsProgressiveLoading('src/pages/ProjectsSidebar.tsx', read('src/pages/ProjectsSidebar.tsx'));
  assert.match(sidebar, /const roleLabel = user\?\.role\?\.trim\(\) \? normalizeRoleLabel\(user\.role\) : ""/);
  assert.match(sidebar, /const userIdentity = roleLabel \? `\$\{userName\} - \$\{roleLabel\}` : userName/);
  assert.match(sidebar, /<strong title=\{userIdentity\}>\{userIdentity\}<\/strong>/);
  assert.match(sidebar, /<span title=\{user\?\.email\}>\{user\?\.email\}<\/span>/);
  const footer = sidebar.match(/<footer className="mm-sidebar-footer">([\s\S]*?)<\/footer>/)?.[1];
  assert.ok(footer, 'footer is semantic and stays outside the scrolling navigation');
  assert.match(footer, /className="mm-sidebar-footer-brand">Maõno Maps<\/strong>/);
  assert.match(footer, /className="mm-sidebar-logout"/);
  assert.match(footer, /aria-label="Sair da conta"/);
  assert.match(footer, /title="Sair"/);
  assert.match(footer, /void onLogout\(\)/);
  assert.match(footer, /<svg[\s\S]*?aria-hidden="true"[\s\S]*?<path/);
  assert.match(footer, /<span className="mm-sidebar-label">Sair<\/span>/);
  assert.doesNotMatch(footer, /normalizeRoleLabel|user\?\.role|central geográfica|⎋|<img/);
  assert.equal(sidebar.match(/void onLogout\(\)/g)?.length, 1, 'one existing logout callback path');
  assert.ok(sidebar.indexOf('</nav>') < sidebar.indexOf('<footer className="mm-sidebar-footer">'));
});

test('sidebar height, single scroll container, identity ellipsis and borderless logout are explicit', () => {
  const css = postcss.parse(read('src/pages/Projects/projects.css'));
  const declarations = selector => {
    const values = new Map();
    css.walkRules(rule => {
      if (rule.parent === css && rule.selectors.includes(selector)) {
        rule.walkDecls(declaration => values.set(declaration.prop, declaration.value));
      }
    });
    return values;
  };
  const aside = declarations('.mm-projects-sidebar');
  assert.match(aside.get('height'), /^100(?:d|s)?vh$/);
  assert.equal(aside.get('overflow'), 'hidden');
  assert.equal(aside.get('display'), 'flex');
  assert.equal(aside.get('flex-direction'), 'column');
  const nav = declarations('.mm-sidebar-nav');
  assert.equal(nav.get('flex'), '1');
  assert.equal(nav.get('min-height'), '0');
  assert.equal(nav.get('overflow-y'), 'auto');
  assert.equal(nav.get('overflow-x'), 'hidden');
  assert.equal(nav.get('overscroll-behavior-y'), 'contain', 'menu gestures never chain to the page');
  for (const selector of ['.mm-sidebar-head', '.mm-sidebar-footer']) {
    assert.equal(declarations(selector).get('flex-shrink'), '0', `${selector} remains pinned`);
  }
  for (const selector of ['.mm-sidebar-user-copy strong', '.mm-sidebar-user-copy span']) {
    const text = declarations(selector);
    assert.equal(text.get('white-space'), 'nowrap');
    assert.equal(text.get('overflow'), 'hidden');
    assert.equal(text.get('text-overflow'), 'ellipsis');
  }
  const footer = declarations('.mm-sidebar-footer');
  assert.equal(footer.get('border'), '0');
  assert.equal(footer.get('border-top'), '1px solid var(--mm-border)', 'retain only the requested separator');
  assert.equal(footer.get('background'), 'transparent');
  const logout = declarations('.mm-sidebar-logout');
  assert.equal(logout.get('border'), '0');
  assert.equal(logout.get('background'), 'transparent');
  assert.equal(logout.get('box-shadow'), 'none');
  assert.match(declarations('.mm-sidebar-logout:focus-visible').get('outline'), /^2px solid /);
  css.walkRules(rule => {
    if (rule.parent.type !== 'atrule' || !rule.selectors.includes('.mm-projects-sidebar')) return;
    rule.walkDecls('height', declaration => assert.match(declaration.value, /^100(?:d|s)?vh$/, 'responsive layouts retain viewport height'));
    rule.walkDecls('overflow-y', declaration => assert.equal(declaration.value, 'hidden', 'the outer sidebar never becomes a second scroll area'));
  });
  assert.equal(declarations(':root').get('--mm-sidebar-open'), '300px');
  assert.equal(declarations(':root').get('--mm-sidebar-collapsed'), '92px');
});

test('sidebar and organization styling do not modify page, card, table, modal or layout styles', { skip: !hasOriginal }, () => {
  const path = 'src/pages/Projects/projects.css';
  const withoutSidebar = source => {
    const css = postcss.parse(source);
    css.walkComments(comment => comment.remove());
    css.walkRules(rule => {
      if (rule.selector.includes('.mm-sidebar-') || rule.selector.includes('.mm-projects-sidebar') || rule.selector.includes('.mm-organization-')) rule.remove();
      else if (rule.selector === ':root') rule.walkDecls(declaration => {
        if (declaration.prop.startsWith('--mm-sidebar-')) declaration.remove();
      });
    });
    // Compare declarations/selector/at-rule context, not whitespace or source offsets.
    const entries = [];
    css.walkDecls(declaration => entries.push([
      declaration.parent.selector,
      declaration.parent.parent.type === 'atrule' ? declaration.parent.parent.params : null,
      declaration.prop, declaration.value, declaration.important || false,
    ]));
    return entries;
  };
  const baseline = execFileSync('git', ['show', `${original}:${path}`], { cwd: root, encoding: 'utf8' });
  assert.deepEqual(withoutSidebar(restoreTicketRefreshFocusStyles(read(path))), withoutSidebar(baseline));
});

// The save refactor intentionally replaces only this endpoint's POST writer.
test('public project listing still authorizes session before listing the active organization',()=>{
 const endpoint=read('functions/api/projects/index.js');
 assert.ok(endpoint.indexOf('await requireSession') < endpoint.indexOf('await listProjectsForActiveOrganization'));
 assert.match(endpoint,/request.method === "GET"[\s\S]*listProjectsForActiveOrganization\(env,user\)/);
 assert.match(endpoint,/reserveProjectCreation/);
});
