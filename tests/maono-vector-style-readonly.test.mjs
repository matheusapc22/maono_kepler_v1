import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { buildMapCapabilities } from "../functions/_lib/map-panel-service.js";
import { withWorkspaceEditingParity } from "../functions/_lib/project-map-workspace-capabilities.js";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import { QUINTILE_CATEGORY } from "../src/pages/Kepler/components/maono-map-shell/sector-classes.ts";
import { SECTOR_BREAKS } from "../src/pages/Kepler/components/maono-map-shell/sector-breaks.ts";
import { paletteById } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";
import { normalizeKeplerLayers } from "../src/pages/Kepler/engine-adapter/selectors.ts";

// Render real React components in memory. Import the same field resolver directly
// to avoid initializing the whole map runtime through the adapter's barrel.
const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/pages/Kepler/", import.meta.url)),
    contents: `
      import { createElement } from "react";
      import { renderToStaticMarkup } from "react-dom/server.browser";
      import LayerInspector from "./components/maono-layer-panel/LayerInspector.tsx";
      export const render = props => renderToStaticMarkup(createElement(LayerInspector, props));
    `,
  },
  write: false, bundle: true, jsx: "automatic", platform: "browser", format: "esm",
  loader: { ".css": "empty" },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "layer-management",
    setup(plugin) {
      plugin.onResolve({ filter: /^\.\.\/\.\.\/engine-adapter$/ }, () => ({
        path: fileURLToPath(new URL("../src/pages/Kepler/engine-adapter/layer-management.ts", import.meta.url)),
      }));
    },
  }],
});
const { render } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const consultation = buildMapCapabilities({ viewerAllowed: true });
const editor = buildMapCapabilities({ viewerAllowed: true, editorAllowed: true });
const summary = /<section[^>]*aria-label="Aparência dos setores"[^>]*>/;
const mutable = /<(input|select|textarea|button)\b|role="(slider|switch|combobox|spinbutton)"/;

function inspect({ capabilities = consultation, thematic = false, stroked = true, attached = true, strokeWidth = 0.4,
  reversed = false, indicator = "populacao", domain = [0, 1624], quintiles = false } = {}) {
  const fields = [{ name: indicator, type: ["area_km2", "densidade"].includes(indicator) ? "real" : "integer", fieldIdx: 0, filterProps: { domain } }];
  const colors = [...paletteById("fire").colors];
  if (reversed) colors.reverse();
  const dataset = {
    id: IBGE_ID, label: "Setores", fields,
    metadata: attached ? {
      maonoLab: {
        nativeDatasetId: IBGE_ID, mount: "internal-test-mount", count: 1363,
        analysis: { dataset: "setores", revision: "ibge2022-59b893faf81e3951", mode: "territory" },
      },
    } : {},
  };
  const raw = {
    id: "sectors", type: "vectorTile",
    config: {
      dataId: IBGE_ID, label: "Setores", color: [34, 173, 164],
      colorField: thematic ? fields[0] : null, colorScale: "quantize",
      visConfig: {
        colorRange: { name: "maono:fire", colors, reversed, category:quintiles ? QUINTILE_CATEGORY : "Maõno" },
        opacity: 0.6, stroked, strokeColor: [11, 79, 91], strokeWidth, strokeOpacity: 0.95,
      },
    },
  };
  const [layer] = normalizeKeplerLayers([raw], [raw.id], raw.id, { [IBGE_ID]: dataset });
  const html = render({
    layer, datasets: [dataset], canEditStructure: capabilities.editLayers,
    canEditStyle: capabilities.editLayerStyle, layerBlending: null, overlayBlending: null,
    onDatasetChange: assert.fail, onColumnsChange: assert.fail, onStyleChange: assert.fail,
  });
  assert.doesNotMatch(html, /internal-test-mount/);
  return html;
}

test("consulta do IBGE exibe cor fixa, opacidades e espessura sem controles de edição", () => {
  assert.equal(consultation.inspectLayer, true);
  assert.equal(consultation.editLayerStyle, false);
  const html = inspect();
  assert.match(html, /modo de visualização/i);
  assert.match(html, summary);
  for (const value of ["#22ADA4", "60%", "#0B4F5B", "0,4 px", "95%"]) {
    assert.ok(html.includes(value), value);
  }
  assert.doesNotMatch(html, mutable);
});

test("consulta temática apresenta indicador e paleta e identifica a borda desativada", () => {
  const html = inspect({ thematic: true, stroked: false });
  assert.match(html, summary);
  assert.match(html, /População/);
  assert.match(html, /Maõno Fogo/);
  assert.match(html, /Desativado/i);
  assert.doesNotMatch(html, mutable);
});

test("a escala pelo indicador apresenta os limites da base, unidade e sentido nos dois perfis", () => {
  for (const [indicator, domain, unit, lo, hi] of [
    ["populacao",[0,1624],"pessoas","0","1.624"],
    ["domicilios",[0,805],"domicílios","0","805"],
    ["area_km2",[0.003243955,66.6931716],"km²","0,0032","66,6932"],
    ["densidade",[0,77838.380712],"pessoas/km²","0","77.838,3807"],
  ]) for (const reversed of [true, false]) for (const capabilities of [editor,consultation]) {
    const html = inspect({ capabilities, thematic:true, indicator, domain, reversed });
    const ramp = html.match(/class="maono-sector-ramp"[^]*?<\/small>/)?.[0] ?? "";
    for(const label of [unit,">"+lo+"<",">"+hi+"<",reversed ? "Cores invertidas" : "Ordem original"]) assert.ok(ramp.includes(label),label);
    const colors = [...paletteById("fire").colors];
    assert.deepEqual(ramp.match(/#[A-F0-9]{6}/g),reversed ? colors.reverse() : colors);
    if(capabilities === editor) {
      assert.match(html,new RegExp('aria-pressed="' + reversed + '"[^>]*><span aria-hidden="true">⇄</span> Inverter cores'));
      assert.equal((html.match(/<button[^>]+aria-label="[^"]+, (Sequencial|Divergente)"/g) ?? []).length,5);
      assert.equal((html.match(/class="is-selected" aria-pressed="true"/g) ?? []).length,1);
    } else assert.doesNotMatch(html,mutable);
  }
});

test("domínio ilegível não vira rótulo inventado e cor fixa não exibe inversão", () => {
  for(const domain of [[0,0], [0,null], [0,Infinity], [9,2], []]) {
    assert.match(inspect({thematic:true,domain}),/Escala indisponível/);
  }
  assert.doesNotMatch(inspect({capabilities:editor}),/Inverter cores|maono-sector-ramp/);
});

test("Extra 1.4 • legenda de população inclui zero na primeira faixa, cortes exclusivos e amostra sem dado", () => {
  for(const capabilities of [editor, consultation]) {
    const html=inspect({capabilities,thematic:true,quintiles:true});
    for(const label of ["0 – 291","292 – 467","468 – 578","579 – 708","709 – 1.624","Sem informação","Quintis","Setores na base completa"]) {
      assert.ok(html.includes(label),label);
    }
    assert.match(html,/#9199A8/);
    if (capabilities===editor) assert.match(html,/aria-pressed="true"[^>]*>Quintis/);
    else assert.doesNotMatch(html,mutable);
  }
});

test("Extra 1.4 • a legenda e o resumo usam as mesmas cinco cores inclusive após inversão", () => {
  for(const [indicator,{min,max,counts}] of Object.entries(SECTOR_BREAKS)) for(const reversed of [false,true]) {
    const html=inspect({capabilities:editor,thematic:true,quintiles:true,reversed,indicator,domain:[min,max]});
    const summary=html.match(/class="maono-sector-ramp__strip"[^]*?<\/div>/)[0].match(/#[A-F0-9]{6}/g);
    const legend=html.match(/class="maono-sector-legend"[^]*?<\/section>/)[0];
    assert.equal(summary.length,5);
    assert.deepEqual(legend.match(/#[A-F0-9]{6}/g),[...summary,"#9199A8"]);
    assert.deepEqual([...legend.matchAll(/<b>(\d+)<\/b>/g)].map(m=>Number(m[1])),counts);
    if(indicator==="area_km2") assert.match(legend,/0,02567/);
  }
});

test("Extra 1.4 • projetos antigos mantêm vinte tons e a opção de intervalos iguais",()=>{
  const html=inspect({capabilities:editor,thematic:true});
  assert.match(html,/aria-pressed="true"[^>]*>Intervalos iguais/);
  const legend=html.match(/class="maono-sector-legend"[^]*?<\/section>/)[0];
  assert.equal(legend.match(/#[A-F0-9]{6}/g).length,21);
  assert.doesNotMatch(legend,/Setores na base completa/);
});

test("uma referência sem vínculo não recebe o resumo do IBGE nem o editor de aparência", () => {
  for (const capabilities of [consultation, editor]) {
    const html = inspect({ capabilities, attached: false });
    assert.doesNotMatch(html, summary);
    assert.doesNotMatch(html, mutable);
  }
});

test("edição oferece os dois códigos de cor e o ajuste de borda fina", () => {
  const html = inspect({ capabilities: editor, strokeWidth: 1 });
  assert.doesNotMatch(html, summary);
  assert.match(html, /aria-label="Código hexadecimal da cor fixa"/);
  assert.match(html, /aria-label="Código hexadecimal do contorno"/);
  assert.match(html, /Usar borda fina/);
});

test("opacidades e borda têm os mesmos limites nos campos numéricos e nos deslizadores", () => {
  const html = inspect({ capabilities: editor });
  const inputs = html.match(/<input\b[^>]+>/g);
  for (const type of ["number", "range"]) {
    const controls = inputs.filter(tag => tag.includes(`type="${type}"`));
    assert.equal(controls.length, 3);
    for (const control of controls) {
      const width = control.includes('aria-label="Espessura');
      const [min, max, step] = width ? ["0.1", "10", "0.1"] : ["0", "100", "1"];
      assert.ok(control.includes(`min="${min}"`) && control.includes(`max="${max}"`), control);
      assert.ok(control.includes(`step="${step}"`), control);
    }
  }
});

test("ao desligar o contorno, o editor mantém o interruptor e esconde os ajustes da borda", () => {
  const html = inspect({ capabilities: editor, stroked: false });
  assert.match(html, /aria-label="Ativar contorno"/);
  assert.match(html, /aria-checked="false"/);
  assert.doesNotMatch(html, /Código hexadecimal do contorno|Usar borda fina|aria-label="Espessura|Opacidade do contorno/);
});

test("a cópia de proposta do viewer conserva a edição que recebeu, sem salvar o projeto", () => {
  const { capabilities } = withWorkspaceEditingParity({ mode: "viewer", capabilities: consultation });
  assert.equal(capabilities.editLayerStyle, true);
  assert.equal(capabilities.requestProjectChange, true);
  assert.equal(capabilities.saveMap, false);
  const html = inspect({ capabilities, thematic: true });
  assert.doesNotMatch(html, summary);
  assert.doesNotMatch(html, /aria-label="Código hexadecimal da cor fixa"/);
  assert.match(html, /aria-label="Código hexadecimal do contorno"/);
});
