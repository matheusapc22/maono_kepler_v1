import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = "../src/pages/Projects/components/";

const [
  cardSource,
  sectionSource,
  menuSource,
  panelSource,
  cardsCssSource,
  panelCssSource,
] = await Promise.all([
  readFile(new URL(`${base}ProjectCard.tsx`, import.meta.url), "utf8"),
  readFile(new URL(`${base}ProjectsSection.tsx`, import.meta.url), "utf8"),
  readFile(new URL(`${base}ProjectActionsMenu.tsx`, import.meta.url), "utf8"),
  readFile(new URL(`${base}ProjectMetadataPanel.tsx`, import.meta.url), "utf8"),
  readFile(new URL(`${base}project-cards.css`, import.meta.url), "utf8"),
  readFile(
    new URL(`${base}project-metadata-panel.css`, import.meta.url),
    "utf8",
  ),
]);

test("menu possui atributos ARIA e item de edição", () => {
  assert.match(menuSource, /aria-label=\{`Mais ações do projeto/);
  assert.match(menuSource, /aria-haspopup="menu"/);
  assert.match(menuSource, /aria-expanded=\{open\}/);
  assert.match(menuSource, /role="menu"/);
  assert.match(menuSource, /role="menuitem"/);
  assert.match(menuSource, />Editar informações</);
});

test("menu usa portal, teclado e retorno de foco", () => {
  assert.match(menuSource, /createPortal\(/);
  assert.match(menuSource, /document\.body/);
  assert.match(menuSource, /event\.key === "Enter"/);
  assert.match(menuSource, /event\.key === " "/);
  assert.match(menuSource, /event\.key === "Escape"/);
  assert.match(menuSource, /buttonRef\.current\?\.focus\(\)/);
  assert.doesNotMatch(menuSource, /\bfetch\s*\(/);
});

test("card isolates only actual controls and portal, not their empty wrapper", () => {
  const actionsIndex = cardSource.indexOf("className=\"mm-project-card__actions\"");
  const actionsWrapper = cardSource.slice(actionsIndex, cardSource.indexOf("{canEditMetadata ?", actionsIndex));
  assert.ok(actionsIndex >= 0);
  assert.doesNotMatch(actionsWrapper, /onClick|onPointerDown|stopPropagation/);
  assert.match(cardSource, /event\.target\.closest\("button, \[role='menu'\]"\)/);
  assert.match(cardSource, /onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/);
  assert.match(cardSource, /event\.stopPropagation\(\);\s*void onFavoriteToggle\?\.\(project\)/);
  assert.match(cardSource, /event\.target !== event\.currentTarget/);
  assert.equal(menuSource.match(/onPointerDown=\{\(event\) => event\.stopPropagation\(\)\}/g)?.length, 3);
  assert.match(menuSource, /event\.stopPropagation\(\);\s*onOpenChange\(false\);\s*onEdit\(\)/);
  assert.doesNotMatch(cardSource, /<Link|mm-project-card__open/);
});

test("menu depende de canEditMetadata e autor vem do projeto", () => {
  assert.match(cardSource, /canEditMetadata\?: boolean/);
  assert.match(cardSource, /\{canEditMetadata \? \(/);
  assert.match(cardSource, /project\.createdBy\?\.name/);
  assert.doesNotMatch(cardSource, /\buser\.name\b/);
  assert.doesNotMatch(cardSource, /useSession\(/);
});

test("ProjectsSection controla um menu e integra o modal fora do map", () => {
  assert.match(sectionSource, /actionsOpenSlug/);
  assert.match(
    sectionSource,
    /setActionsOpenSlug\(open \? project\.slug : null\)/,
  );
  assert.match(sectionSource, /<ProjectMetadataPanel/);
  assert.match(sectionSource, /open=\{Boolean\(editingProject\)\}/);
  assert.match(sectionSource, /const canEditMetadata = \(project: ProjectListItem\) =>\s*canProjectEdit\(project\) && project\.canEditMetadata !== false;/);
  assert.match(sectionSource, /canEditMetadata=\{canEditMetadata\(project\)\}/);
  assert.match(sectionSource, /canEdit=\{canEditMetadata\}/);
  assert.match(sectionSource, /returnFocusRef=\{returnFocusRef\}/);
  assert.match(sectionSource, /onOpen=\{openProject\}/);
  assert.match(sectionSource, /onView=\{openProject\}/);
  assert.match(sectionSource, /const updatedProject = \{ \.\.\.metadata, description: metadata\.description \?\? "" \}/);
  assert.match(sectionSource, /setEditingProject\(updatedProject\);\s*onProjectUpdated\(updatedProject, true\)/);

  const panelIndex = sectionSource.indexOf("<ProjectMetadataPanel");
  const mapIndex = sectionSource.indexOf("visibleProjects.map");
  assert.ok(mapIndex >= 0);
  assert.ok(panelIndex > mapIndex);
});

test("seção fecha menu e painel ao trocar seção ou ocultar projeto", () => {
  assert.match(
    sectionSource,
    /setActionsOpenSlug\(null\);\s*setEditingProject\(null\);\s*\}, \[section\]\)/,
  );
  assert.match(sectionSource, /!visibleProjects\.some\(/);
  assert.match(sectionSource, /setEditingProject\(null\)/);
});

test("cards deixam de depender de um gate global de thumbnails", () => {
  assert.doesNotMatch(sectionSource, /settledThumbnailKeys/);
  assert.doesNotMatch(sectionSource, /visibleThumbnailKeys/);
  assert.doesNotMatch(sectionSource, /allVisibleThumbnailsSettled/);
  assert.doesNotMatch(sectionSource, /holdThumbnailShimmer/);
  assert.doesNotMatch(sectionSource, /onThumbnailSettled/);
  assert.match(sectionSource, /subscribePreviewStatus/);
  assert.match(sectionSource, /FAILED_FINAL.*SUPERSEDED/);
});

test("modal consulta metadados atuais e edita somente título e descrição", () => {
  assert.match(panelSource, /fetchProjectMetadata\(project\.slug/);
  assert.match(panelSource, /updateProjectMetadata\(metadata\.slug/);
  assert.match(panelSource, /name="name"/);
  assert.match(panelSource, /name="description"/);
  assert.match(panelSource, /const TITLE_LIMIT = 120;/);
  assert.match(panelSource, /const DESCRIPTION_LIMIT = 1000;/);
  assert.match(panelSource, /minLength=\{3\} maxLength=\{TITLE_LIMIT\} required/);
  assert.match(panelSource, /maxLength=\{DESCRIPTION_LIMIT\}/);
  assert.match(panelSource, /metadataVersion:\s*metadata\.metadataVersion/);
  assert.doesNotMatch(panelSource, /name="slug"/);
  assert.doesNotMatch(panelSource, /name="organization/);
  assert.doesNotMatch(panelSource, /name="createdBy"/);
  assert.doesNotMatch(panelSource, /name="(?:active|id|createdAt|updatedAt|updatedBy|metadataVersion)"/);
});

test("RF-20 usa o resumo autorizado, os limites e as mensagens associadas a cada campo", () => {
  assert.match(panelSource, /<ProjectPageIcon\s+name="map-pinned"/);
  assert.doesNotMatch(panelSource, /<DocumentIcon\s+name="folder"|Projeto da organização/);
  assert.match(panelSource, /<strong>\{metadata\.name\}<\/strong>/);
  assert.match(panelSource, /const active = metadata\.active/);
  assert.match(panelSource, /active === true \? "Ativo" : active === false \? "Inativo" : "Status não informado"/);
  assert.match(panelSource, /<form\b[^>]*aria-label="Informações editáveis do projeto"/);
  assert.doesNotMatch(panelSource, /-editable"\}|>Informações editáveis<|Esses dados aparecem no card/);
  for (const [key, label, limit] of [["name", "Título", "120"], ["description", "Descrição", "1.000"]]) {
    assert.ok(panelSource.includes('<label htmlFor={id + "-' + key + '"}>' + label + '</label>'));
    assert.ok(panelSource.includes('id={id + "-' + key + '"}'));
    assert.ok(panelSource.includes('aria-describedby={id + "-' + key + '-info"}'));
    assert.ok(panelSource.includes('id={id + "-' + key + '-info"}'));
    assert.ok(panelSource.includes('aria-invalid={!!' + key + 'Error}'));
    assert.ok(panelSource.includes('aria-live="polite">{' + key + 'Error}'));
    assert.ok(panelSource.includes('{form.' + key + '.length}/' + limit + ' caracteres'));
  }
});

test("RF-20 mantém cinco dados protegidos e vincula a versão do histórico ao GET", () => {
  const history = panelSource.match(/function ProjectHistory\b[\s\S]*?<\/dl>/)?.[0];
  assert.ok(history);
  assert.match(history, /<dl\s+className="mm-project-metadata-history"/);
  assert.match(history, /data-metadata-version=\{metadata\.metadataVersion\}/);
  assert.deepEqual([...history.matchAll(/\[\s*"([^"]+)",/g)].map(match => match[1]), [
    "Organização", "Criado por", "Criado em", "Última alteração por", "Última alteração em",
  ]);
  assert.match(history, /fields\.map\([\s\S]*<dt>\{label\}<\/dt>\s*<dd>\{value\}<\/dd>/);
  assert.match(history, /metadata\.organization\?\.name\?\.trim\(\)/);
  assert.doesNotMatch(history, /metadata\.slug|Slug/);
  assert.match(history, /formatMetadataDate\(metadata\.createdAt\)/);
  assert.match(history, /formatMetadataDate\(metadata\.updatedAt\)/);
  assert.doesNotMatch(panelSource, /Horário de Brasília|Campos somente leitura, mantidos pelo sistema/);
  assert.match(history, /Somente leitura/);
});

test("modal possui estados, fundo inerte, nome acessível e contenção de foco", () => {
  for (const state of [
    "closed",
    "opening",
    "loading",
    "ready",
    "saving",
    "success",
    "conflict",
    "denied",
    "error",
  ]) {
    assert.match(panelSource, new RegExp(`"${state}"`));
  }

  assert.match(panelSource, /<dialog\b/);
  assert.match(panelSource, /\.showModal\(\)/);
  assert.match(panelSource, /\.close\(\)/);
  assert.match(panelSource, /role="dialog"/);
  assert.match(panelSource, /aria-modal="true"/);
  assert.match(panelSource, /const DIALOG_TITLE = "INFORMAÇÕES DO PROJETO"/);
  assert.match(panelSource, /aria-label=\{opening \? DIALOG_TITLE : undefined\}/);
  assert.match(panelSource, /aria-labelledby=\{opening \? undefined : id \+ "-title"\}/);
  assert.match(panelSource, /<h2\b[^>]*id=\{id \+ "-title"\}[^>]*>\{DIALOG_TITLE\}<\/h2>/);
  assert.match(panelSource, /<UniversalLoader accessibleLabel="Carregando informações do projeto"/);
  assert.doesNotMatch(panelSource, /-intro"|Editar projeto|Altere somente as informações editáveis/);
  assert.match(panelSource, /onCancel=/);
  assert.match(panelSource, /FOCUSABLE_SELECTOR/);
  assert.match(panelSource, /event\.key !== "Tab"/);
  assert.match(panelSource, /event\.key === "Escape"/);
  assert.match(panelSource, /returnFocusRef/);
});

test("modal protege alterações não salvas e oferece visualização sem submeter", () => {
  assert.match(panelSource, /Descartar as alterações não salvas/);
  assert.match(panelSource, /window\.confirm/);
  assert.match(panelSource, /dirty/);
  assert.match(panelSource, /is-view" type="button"\s+onClick=\{viewProject\}[\s\S]*?Visualizar projeto/);
  assert.match(panelSource, /function viewProject\(\)[\s\S]*?!allowDiscard\(\)\) return;\s*onClose\(\);\s*onView\(project\)/);
  assert.doesNotMatch(panelSource, /onMouseDown=\{[\s\S]*?event\.target === event\.currentTarget/);
});

test("conflito não sobrescreve e oferece carregar versão atual", () => {
  assert.match(panelSource, /requestFailure\.status === 409/);
  assert.match(
    panelSource,
    /setConflictProject\(requestFailure\.currentProject\)/,
  );
  assert.match(panelSource, />\s*Carregar versão atual\s*</);
  assert.match(panelSource, /loadConflictVersion/);
});

test("salvar atualiza o card e fecha após sucesso", () => {
  assert.match(panelSource, /const canSave = !suspended && !!metadata && dirty && !nameError && !descriptionError &&\s*!denied/);
  assert.match(panelSource, /form=\{id \+ "-form"\} disabled=\{!canSave\}/);
  assert.match(panelSource, /if \(!metadata \|\| !canSave \|\| savingRef\.current\) return;\s*savingRef\.current = true;/);
  assert.match(panelSource, /onUpdated\(updated\)/);
  assert.match(panelSource, /setStatus\("success"\)/);
  assert.match(panelSource, /window\.setTimeout/);
  assert.match(panelSource, /onClose\(\)/);
});

test("CSS posiciona ações e mantém contraste", () => {
  assert.match(cardsCssSource, /\.mm-project-card__actions/);
  assert.match(cardsCssSource, /\.mm-project-card__more/);
  assert.match(cardsCssSource, /\.mm-project-card__creator/);
  assert.match(cardsCssSource, /min-width:\s*48px/);
  assert.match(cardsCssSource, /background:\s*#09111a/);
  assert.match(cardsCssSource, /focus-visible/);
});

test("CSS do diálogo nativo centraliza o modal V2 e limita a rolagem ao interior", () => {
  assert.match(panelCssSource, /\.mm-project-metadata-panel::backdrop/);
  assert.match(panelCssSource, /width:\s*min\(1032px,\s*calc\(100% - 48px\)\)/);
  assert.match(panelCssSource, /max-height:\s*calc\(100dvh - 48px\)/);
  assert.match(panelCssSource, /min-height:\s*0/);
  assert.match(panelCssSource, /grid-template-columns:\s*minmax\(0,\s*1\.17fr\)\s+minmax\(0,\s*1fr\)/);
  assert.doesNotMatch(panelCssSource, /translateX\(28px\)|min\(480px,\s*92vw\)/);
  assert.match(panelCssSource, /overflow-x:\s*hidden/);
  assert.match(panelCssSource, /overflow-y:\s*auto/);
  assert.match(panelCssSource, /@media \(max-width:\s*767px\)/);
  assert.match(panelCssSource, /calc\(100% - 24px\)/);
  assert.match(panelCssSource, /width:\s*100%/);
  assert.match(panelCssSource, /:focus-visible/);
  assert.match(panelCssSource, /prefers-reduced-motion/);
});
