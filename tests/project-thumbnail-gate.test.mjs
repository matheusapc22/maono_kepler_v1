import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

const card = await readFile(
  new URL(
    "../src/pages/Projects/components/ProjectCard.tsx",
    import.meta.url,
  ),
  "utf8",
);
const placeholder = await readFile(
  new URL(
    "../src/pages/Projects/components/ProjectMapPlaceholder.tsx",
    import.meta.url,
  ),
  "utf8",
);
const section = await readFile(
  new URL(
    "../src/pages/Projects/components/ProjectsSection.tsx",
    import.meta.url,
  ),
  "utf8",
);
const utils = await readFile(
  new URL(
    "../src/pages/Projects/components/project-card-utils.ts",
    import.meta.url,
  ),
  "utf8",
);
const cardStyles = await readFile(
  new URL(
    "../src/pages/Projects/components/project-cards.css",
    import.meta.url,
  ),
  "utf8",
);
const skeletonStyles = await readFile(
  new URL("../src/components/loading/Skeleton.css", import.meta.url),
  "utf8",
);

const { build } = await import("esbuild");
const compiledUtils = await build({
  entryPoints: [fileURLToPath(new URL("../src/pages/Projects/components/project-card-utils.ts", import.meta.url))],
  bundle: true, platform: "node", format: "esm", write: false,
});
const thumbnailIdentity = await import(`data:text/javascript;base64,${Buffer.from(compiledUtils.outputFiles[0].contents).toString("base64")}`);

test("a identidade do PNG legado não assume a revisão positiva do config", () => {
  const project = { slug: "projeto legado", configRevision: 9, thumbnailStatus: "UNKNOWN", thumbnailRevision: null };
  assert.equal(thumbnailIdentity.projectThumbnailUrl(project), "/api/projects/projeto%20legado/thumbnail?v=0");
  assert.equal(thumbnailIdentity.projectThumbnailRevision(project), 0);
  assert.equal(thumbnailIdentity.projectPreviousReadyThumbnailUrl(project), null);
  const ready = { ...project, thumbnailStatus: "READY", thumbnailRevision: 0 };
  assert.equal(thumbnailIdentity.projectThumbnailUrl(ready), "/api/projects/projeto%20legado/thumbnail?v=0");
  assert.equal(thumbnailIdentity.projectThumbnailRevision(ready), 0);
  assert.equal(thumbnailIdentity.projectPreviousReadyThumbnailUrl(ready), "/api/projects/projeto%20legado/thumbnail?v=0");
});

test("revisão ausente não vira legado zero e URLs explícitas permanecem preservadas", () => {
  const project = { slug: "example", configRevision: 4, thumbnailStatus: "READY" };
  for (const thumbnailRevision of [null, undefined]) {
    const withoutRevision = { ...project, thumbnailRevision };
    assert.equal(thumbnailIdentity.projectThumbnailUrl(withoutRevision), null);
    assert.equal(thumbnailIdentity.projectThumbnailRevision(withoutRevision), null);
    assert.equal(thumbnailIdentity.projectPreviousReadyThumbnailUrl(withoutRevision), null);
  }
  assert.equal(thumbnailIdentity.projectThumbnailUrl({ ...project, thumbnailRevision: 3 }), "/api/projects/example/thumbnail?v=3");
  assert.equal(thumbnailIdentity.projectThumbnailUrl({ ...project, thumbnailUrl: "/api/explicit-preview" }), "/api/explicit-preview");
});

test("grade não fica bloqueada aguardando todos os PNGs", () => {
  assert.doesNotMatch(section, /settledThumbnailKeys/);
  assert.doesNotMatch(section, /allVisibleThumbnailsSettled/);
  assert.doesNotMatch(section, /holdThumbnailShimmer/);
  assert.match(section, /aria-busy=\{loading \|\| contentPending\}/);
  assert.match(section, /contentPending = loading && !loaded/);
  assert.match(section, /style=\{contentPending \? \{ display: "none" \} : undefined\}/);
  assert.match(section, /initialPresentationPending=\{contentPending && index < initialPreviewCount\}/);
});

test("card limita o SVG à apresentação de geração e conclui no decode", () => {
  assert.match(
    card,
    /showGenerationSvg \? \(\s*<ProjectMapPlaceholder/,
  );
  assert.match(card, /resolvePreviewPresentation\(\{/);
  assert.match(card, /generationRevision/);
  assert.match(card, /decodedRevision/);
  assert.match(card, /previousReadyUrl/);
  assert.match(card, /typeof image\.decode === "function"/);
  assert.match(card, /Promise\.race\(\[image\.decode\(\)/);
  assert.match(card, /PREVIEW_DECODE_TIMEOUT/);
  assert.match(
    card,
    /displayImageDecoded \? "is-loaded" : "is-loading"/,
  );
  assert.match(
    card,
    /loading=\{initialPresentationPending \|\| showGenerationSvg \? "eager" : "lazy"\}/,
  );
  const policy = card.match(/loading=\{([^}]+)\}/)?.[1];
  assert.ok(policy);
  const imageLoading = new Function("initialPresentationPending", "showGenerationSvg", `return (${policy});`);
  assert.equal(imageLoading(false, false), "lazy", "ordinary ready images retain lazy loading");
  assert.equal(imageLoading(false, true), "eager", "generation keeps its existing eager behavior");
  assert.equal(imageLoading(true, false), "eager", "initial hidden presentation never delays a visible preview request");
  assert.equal(imageLoading(true, true), "eager");
  assert.match(card, /onError=\{handleDisplayedImageError\}/);
  assert.match(card, /VITE_PROJECT_PREVIEW_TRANSITION_V2/);
});

test("SVG de geração é determinístico e não representa falha ou ausência", () => {
  assert.match(
    placeholder,
    /project\.organizationId \?\? project\.organization_id/,
  );
  assert.match(placeholder, /project\.slug/);
  assert.match(placeholder, /function stableSeed/);
  assert.match(placeholder, /const PALETTES = \[/);
  assert.match(placeholder, /data-preview-status="PENDING"/);
  assert.doesNotMatch(
    placeholder,
    /imageFailed|FAILED|MISSING/,
  );
  assert.doesNotMatch(placeholder, /datasets|GeoJSON|longitude|latitude/);
  assert.match(cardStyles, /--project-preview-ratio:\s*16 \/ 9/);
  assert.match(cardStyles, /aspect-ratio:\s*var\(--project-preview-ratio\)/);
});

test("READY e UNKNOWN carregam imagem; falhas usam fallback neutro ou anterior", () => {
  assert.match(
    utils,
    /!\["READY", "UNKNOWN"\]\.includes\(status\)/,
  );
  assert.match(utils, /project\.thumbnailRevision/);
  assert.match(utils, /thumbnail\?v=/);
  assert.match(utils, /projectPreviousReadyThumbnailUrl/);
  assert.match(card, /ProjectPreviewNeutralState/);
  assert.match(cardStyles, /is-loading-neutral/);
  assert.match(cardStyles, /is-missing-neutral/);
  assert.match(cardStyles, /is-failed-neutral/);
});

test("PENDING usa polling compartilhado, progressivo, cancelável e pausado em aba oculta", async () => {
  const polling = await readFile(new URL("../src/pages/Projects/components/preview-status-polling.ts", import.meta.url), "utf8");
  assert.match(section, /subscribePreviewStatus/);
  assert.match(section, /FAILED_FINAL.*SUPERSEDED/);
  assert.match(polling, /new AbortController/);
  assert.match(polling, /controller.signal.aborted/);
  assert.match(polling, /clearTimeout/);
  assert.match(polling, /document.visibilityState === "hidden"/);
  assert.match(polling, /retryAfterMs/);
  assert.match(polling, /401, 403, 404/);
});

test("transição não causa flash e respeita redução de movimento", () => {
  assert.match(
    cardStyles,
    /mm-project-card__preview img[\s\S]*opacity:\s*0/,
  );
  assert.match(
    cardStyles,
    /mm-project-card__preview img\.is-loaded[\s\S]*opacity:\s*1/,
  );
  assert.match(cardStyles, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(skeletonStyles, /@media \(prefers-reduced-motion:\s*reduce\)/);
  assert.match(skeletonStyles, /animation:\s*none/);
});

test("cache de decode é contextual e a key não depende da revisão", () => {
  assert.match(utils, /activateProjectThumbnailCacheContext/);
  assert.match(card, /mountProjectThumbnail\(/);
  assert.match(utils, /projectCardKey/);
  assert.match(section, /key=\{projectCardKey\(project\)\}/);
  assert.doesNotMatch(section, /activateProjectThumbnailCacheContext\(/);
  assert.match(utils, /activateProjectThumbnailCacheContext\(organizationKey\);/);
  assert.doesNotMatch(
    utils.match(
      /export function projectCardKey[\s\S]*?\n\}/,
    )?.[0] || "",
    /projectThumbnailUrl/,
  );
});

test("uma prévia decodificada acompanha a versão, nunca uma sessão encerrada", async t => {
  const originalImage = globalThis.Image;
  const api = thumbnailIdentity;
  const project = { id: 73, organizationId: 7, slug: "amostra", thumbnailRevision: 3, artifactId: "png-3" };
  const src = "/api/preview-fixa";
  const cached = changes => api.isProjectThumbnailDecoded({ ...project, ...changes }, src);
  const host = { appendChild(image) { this.image = image; } };
  let notified = 0;
  globalThis.Image = class { remove() {} };
  t.after(() => {
    if (originalImage) globalThis.Image = originalImage;
    else delete globalThis.Image;
    api.activateProjectThumbnailCacheContext(null);
  });
  api.activateProjectThumbnailCacheContext("7");
  const mount = () => api.mountProjectThumbnail(host, "7", api.projectThumbnailIdentity(project, src), src, "lazy", async () => {}, () => { notified++; });
  const detach = mount();
  const first = host.image;
  assert.equal(cached(), false);
  first.onload();
  await Promise.resolve();
  assert.equal(cached(), true);
  assert.equal(notified, 1);
  for (const changes of [{ organizationId: 8 }, { id: 74 }, { slug: "novo" }, { thumbnailRevision: 4 }, { artifactId: "png-4" }]) {
    assert.equal(cached(changes), false);
  }
  const unknown = { ...project, thumbnailRevision: null, artifactId: null };
  assert.notEqual(api.projectThumbnailIdentity({ ...unknown, configRevision: 4 }, src),
    api.projectThumbnailIdentity({ ...unknown, configRevision: 5 }, src));
  detach();
  const unmount = mount();
  assert.equal(host.image, first);
  unmount();
  api.activateProjectThumbnailCacheContext("8");
  assert.equal(cached(), false);
  api.activateProjectThumbnailCacheContext("7");
  mount();
  const pending = host.image;
  assert.notEqual(pending, first);
  assert.notEqual(pending.src, first.src);
  const beforeLogout = notified;
  pending.onload();
  api.activateProjectThumbnailCacheContext(null);
  mount();
  await Promise.resolve();
  assert.notEqual(host.image, pending);
  assert.notEqual(host.image.src, pending.src);
  assert.equal(notified, beforeLogout);
  assert.equal(cached(), false);
  host.image.onerror();
  const failed = host.image;
  mount();
  assert.notEqual(host.image, failed);
});

test("aria-busy acompanha geração real, não o carregamento inicial", () => {
  assert.match(card, /const previewBusy =/);
  assert.match(card, /aria-busy=\{previewBusy\}/);
  assert.match(
    card,
    /thumbnailStatus === "READY"[\s\S]*showGenerationSvg/,
  );
});

test("altura fixa legada e shimmer de sidebar permanecem ausentes", () => {
  assert.doesNotMatch(cardStyles, /156px/);
  assert.doesNotMatch(skeletonStyles, /height:\s*156px/);
  assert.doesNotMatch(
    skeletonStyles,
    /\.mm-projects-sidebar[^}]*animation:\s*mm-shimmer/s,
  );
});

test("operation-owned artifact identity takes precedence over a legacy explicit image URL", () => {
  const project = {slug:"map",thumbnailStatus:"READY",thumbnailRevision:2,artifactId:"immutable-one",thumbnailUrl:"/old/reused.png"};
  assert.equal(thumbnailIdentity.projectThumbnailUrl(project),"/api/projects/map/thumbnail?v=2&artifactId=immutable-one");
  assert.equal(thumbnailIdentity.projectPreviousReadyThumbnailUrl({...project,thumbnailStatus:"FAILED"}),"/api/projects/map/thumbnail?v=2&artifactId=immutable-one");
});
