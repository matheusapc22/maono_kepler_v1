import assert from "node:assert/strict";
import { test } from "node:test";
import { buildColorClasses, colorStatistics, paletteSwatch, MISSING_COLOR } from "../src/pages/Kepler/engine-adapter/color-classes.ts";
import { paletteById } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";

const colors = paletteById("fire").colors;
function scale(sorted, method, integer = true, reversed = false) {
  return buildColorClasses({ stats:colorStatistics(sorted), field:"valor", title:"Valor", method,
    colors:reversed ? [...colors].reverse() : colors, integer, reversed });
}

test("Os percentis discretos usam os mesmos cortes da API inclusive com 80 observações", () => {
  const sorted = Array.from({length:80}, (_, i) => i + 1);
  const classes = scale(sorted, "quintile");
  assert.deepEqual(classes.bins.map(bin => bin.lo), [1,16,32,48,64]);
  assert.deepEqual(classes.bins.map(bin => bin.count), [15,16,16,16,17]);
  assert.equal(classes.index(32), 2);
  assert.equal(classes.index(80), 4);
});

test("Uma paleta de vinte tons produz cinco faixas em quintis e mantém as vinte em intervalos iguais", () => {
  const values = Array.from({length:101}, (_, i) => 2 * i - 100);
  for (const [method, n] of [["equal",20],["quintile",5]]) {
    const direct = scale(values, method), reverse = scale(values, method, true, true);
    assert.equal(direct.bins.length, n);
    assert.deepEqual(direct.bins.map(b=>b.color), reverse.bins.map(b=>b.color).reverse());
    for (const [i, bin] of direct.bins.entries()) {
      assert.equal(direct.index(bin.lo), i);
      assert.equal(direct.color(bin.lo), bin.color);
      assert.equal(direct.index(bin.hi), Math.min(n-1, i+1));
    }
    assert.equal(direct.color(null), MISSING_COLOR);
    assert.equal(direct.color(NaN), MISSING_COLOR);
  }
});

test("A legenda não inventa faixas vazias para cinco valores ou para dados constantes", () => {
  const exact = scale([1,2,3,4,5], "quintile");
  assert.equal(exact.bins.length, 5);
  const tied = scale([0,0,0,0,0,0,4,4,9,9], "quintile");
  // Ranks 2, 4 and 6 are tied at zero. Rank 8 is four, so the upper
  // interval contains both fours and both nines, just as in percentile_disc.
  assert.deepEqual(tied.bins.map(b => b.lo), [0,4]);
  assert.deepEqual(tied.bins.map(b => b.count), [6,4]);
  for (const mode of ["equal","quintile"]) {
    const one = scale([-1,-1], mode);
    assert.equal(one.bins.length, 1);
    assert.equal(one.bins[0].label, "-1");
    const narrow = scale([11,12,13], mode);
    assert.equal(narrow.bins.length, 3);
    assert.equal(new Set([11,12,13].map(narrow.color)).size,3);
  }
});

test("Preserva detalhes decimais em faixas estreitas e interpola paletas curtas", () => {
  const spec = scale([0.000001,0.000002,0.000003], "equal", false);
  assert.equal(new Set(spec.bins.map(bin=>bin.label)).size, 20);
  const short = ["#000000","#FFFFFF"];
  assert.deepEqual([0,1,2,3,4].map(i=>paletteSwatch(short,5,i,false)),
    ["#000000","#404040","#808080","#BFBFBF","#FFFFFF"]);
});
