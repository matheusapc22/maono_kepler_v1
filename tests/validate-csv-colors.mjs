// node --experimental-strip-types tests/validate-csv-colors.mjs tests/fixtures/maono-histograma-sintetico.csv
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LayerClasses } from "@kepler.gl/layers";
import { processCsvData } from "@kepler.gl/processors";
import { assignGpuChannel, KeplerTable } from "@kepler.gl/table";
import { getDefaultFilter } from "@kepler.gl/utils";
import { colorView } from "../src/pages/Kepler/engine-adapter/color-classes.ts";
import { reconcileFilteredColors } from "../src/pages/Kepler/reducers/filtered-color-domains.ts";
import { paletteById } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";

const csv = readFileSync(process.argv[2], "utf8");
const id = "exemplo";
let checked = 0;
for (const [town, count, limits, range] of [
  ["Vila Exemplo", 18, [10,13,17,20,24,27]],
  ["Lago Modelo", 18, [100,130,170,200,240,270]],
  ["Lago Modelo", 6, [150,160,170,180,190,200], [150,200]],
  ["Serra Fictícia", 18, [1000,1300,1700,2000,2400,2700]],
  [null, 54, [10,20,130,240,1700,2700]],
]) for (const method of ["quantize", "quantile"]) {
  const source = processCsvData(csv);
  assert.equal(source.rows.length, 54);
  const table = new KeplerTable({info:{id},color:[20,90,160]});
  await table.importData({data:source});
  const column = value => ({value,fieldIdx:table.fields.findIndex(f=>f.name===value)});
  const filter = (name,value) => {
    const f = {...getDefaultFilter({dataId:id}), ...table.getColumnFilterProps(name), id:name,
      name:[name],fieldIdx:[column(name).fieldIdx],value,enabled:true};
    return f.gpu ? assignGpuChannel(f,[]) : f;
  };
  const filters = town ? [filter("Município",[town])] : [];
  if (range) filters.push(filter("Inteiro",range));
  const layer = new LayerClasses.point({id:"pontos",dataId:id,columns:{lat:column("latitude"),lng:column("longitude")}});
  const datasets = {[id]:table};
  table.filterTable(filters,[layer]);
  layer.updateLayerConfig({colorField:table.fields[column("Inteiro").fieldIdx], colorScale:method});
  layer.updateLayerVisConfig({filled:true,colorRange:{name:"Fogo",type:"sequential",category:"Custom",colors:[...paletteById("fire").colors]}});
  layer.updateLayerDomain(datasets);
  const layerData = [layer.formatLayerData(datasets,undefined,{})];
  const {visState} = reconcileFilteredColors({visState:{datasets,filters,layers:[layer],layerData,animationConfig:{}}});
  const {legend} = colorView(visState.layers[0].config.colorDomain);
  assert.equal(legend.min,limits[0]);
  assert.equal(legend.max,limits.at(-1));
  assert.match(legend.scopeLabel,new RegExp("^"+count+" registros"));
  if (method === "quantile") assert.deepEqual(legend.bins.map(b=>b.lo),limits.slice(0,-1));
  else assert.equal(legend.bins.length,Math.min(20,legend.max-legend.min+1));
  const data = visState.layerData[0];
  const visible = data.data.filter(row => data.getFilterValue(row).every((v,k) =>
    v >= table.gpuFilter.filterRange[k][0] && v <= table.gpuFilter.filterRange[k][1]));
  assert.equal(visible.length,count);
  for (const row of visible) {
    const n = source.rows[row.index][column("Inteiro").fieldIdx];
    const bin = legend.bins.findLast(b => n>=b.lo);
    assert.ok(n<=bin.hi);
    assert.deepEqual(data.getFillColor(row).slice(0,3),bin.color.slice(1).match(/../g).map(x=>parseInt(x,16)));
    checked++;
  }
  console.log(town || "Todos",method,legend.scopeLabel,legend.min,legend.max,legend.bins.length);
}
console.log(checked,"cores conferidas");
