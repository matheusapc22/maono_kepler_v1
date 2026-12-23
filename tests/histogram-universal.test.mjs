import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { buildSmartFilterHistogram } from "../src/pages/Kepler/engine-adapter/filter-histogram-engine.ts";
import { deterministicSampleIndexes } from "../src/pages/Kepler/engine-adapter/dataset-table-reader.ts";

const { processCsvData } = createRequire(import.meta.url)("@kepler.gl/processors");
const file = new URL("./fixtures/maono-histograma-sintetico.csv", import.meta.url);
const parsed = processCsvData(readFileSync(file, "utf8"));
const csv = { id: "exemplo-histograma", fields: parsed.fields, allData: parsed.rows };
const integerDomain = [10, 2700];
const decimalDomain = [1.125, 537.5];

function range(name, domain, value = domain, type = "range") {
  return { name: [name], type, domain, value, enabled: true };
}
function cities(...value) {
  return { name: ["Município"], type: "multiSelect", value, enabled: true };
}
function histogram(dataset, filters, index = 0) {
  const visState = {
    datasets: { [dataset.id]: dataset },
    filters: filters.map((f, i) => ({ id: "teste-" + i, dataId: [dataset.id], ...f })),
  };
  return buildSmartFilterHistogram({ demo: { keplerGl: { map: { visState } } } }, index);
}

// Os limites internos podem ser adaptativos. Cada observação pertence a uma
// única barra, com o extremo direito incluído apenas na última.
function check(h, original, expected) {
  const domain = expected.length ? [Math.min(...expected), Math.max(...expected)] : null;
  assert.deepEqual(h.originalDomain, original, "O domínio original deve ser preservado");
  assert.deepEqual(h.observedDomain, domain, "Extremos reais das linhas do recorte");
  assert.deepEqual(h.displayDomain, domain, "O eixo deve acompanhar o recorte");
  assert.equal(h.quality, "exact");
  assert.equal(h.observedCount, expected.length);
  assert.equal(h.bins.reduce((total, b) => total + b.count, 0), expected.length);
  if (!expected.length) {
    assert.deepEqual(h.bins, []);
    return;
  }
  assert.equal(h.bins[0].start, domain[0]);
  assert.equal(h.bins.at(-1).end, domain[1]);
  if (domain[0] === domain[1]) assert.equal(h.bins.length, 1);
  for (const [index, bin] of h.bins.entries()) {
    if (index) assert.equal(bin.start, h.bins[index - 1].end);
    assert.ok(bin.end > bin.start || domain[0] === domain[1]);
    const last = index === h.bins.length - 1;
    const count = expected.filter(v => v >= bin.start && (v < bin.end || last && v === bin.end)).length;
    assert.equal(bin.count, count, "Frequência da barra " + (index + 1));
  }
}

test("O leitor CSV do editor identifica as categorias, inteiros e decimais dos 54 pontos", () => {
  assert.equal(parsed.rows.length, 54);
  assert.deepEqual(parsed.fields.map(f => [f.name, f.type]), [
    ["latitude", "real"], ["longitude", "real"], ["Município", "string"],
    ["Inteiro", "integer"], ["Decimal", "real"],
  ]);
  check(histogram(csv, [range("Inteiro", integerDomain)]), integerDomain, parsed.rows.map(r => r[3]));
  check(histogram(csv, [range("Decimal", decimalDomain)]), decimalDomain, parsed.rows.map(r => r[4]));
});

for (const [city, scale] of [["Vila Exemplo", 1], ["Lago Modelo", 10], ["Serra Fictícia", 100]]) {
  test(city + " mostra a distribuição inteira do município mesmo com faixa própria estreita", () => {
    const numbers = Array.from({length: 18}, (_, i) => (10 + i) * scale);
    const decimals = Array.from({length: 18}, (_, i) => (1.125 + i / 4) * scale);
    const selection = cities(city);
    const integer = histogram(csv, [selection, range("Inteiro", integerDomain, [15 * scale, 20 * scale])], 1);
    check(integer, integerDomain, numbers);
    const decimal = histogram(csv, [range("Decimal", decimalDomain, [2.375 * scale, 3.625 * scale]), selection]);
    check(decimal, decimalDomain, decimals);
    assert.deepEqual(integer.bins.map(b => b.count), [3, 3, 3, 3, 3, 3]);
    assert.deepEqual(decimal.bins.map(b => b.count), [3, 3, 3, 3, 3, 3]);
  });
}

test("Duas faixas no CSV respeitam a categoria e desconsideram apenas o campo em edição", () => {
  const filters = [cities("Vila Exemplo"), range("Inteiro", integerDomain, [15, 20]),
    range("Decimal", decimalDomain, [2.125, 2.875])];
  check(histogram(csv, filters, 1), integerDomain, [14, 15, 16, 17]);
  check(histogram(csv, filters, 2), decimalDomain, [2.375, 2.625, 2.875, 3.125, 3.375, 3.625]);
});

test("Ampliar, limpar, desativar e reaplicar Município atualiza o domínio da mesma tabela", () => {
  const read = category => histogram(csv, [range("Inteiro", integerDomain, [15, 20]), category]);
  const all = parsed.rows.map(r => r[3]);
  const small = all.slice(0, 18);
  check(read(cities("Vila Exemplo")), integerDomain, small);
  check(read(cities("Vila Exemplo", "Lago Modelo")), integerDomain, all.slice(0, 36));
  check(read({ ...cities("Vila Exemplo"), enabled: false }), integerDomain, all);
  check(read(cities()), integerDomain, all);
  check(read(cities("Vila Exemplo")), integerDomain, small);
});

// A outra fonte usa o contêiner de dados do adaptador com ID arbitrário.
// Nenhuma suposição sobre as chaves ou a revisão da base nacional.
function library(rows) {
  return {
    id: randomUUID(),
    fields: [{name: "Município", type: "string"}, {name: "Saldo", type: "real"},
      {name: "Instante", type: "timestamp"}],
    dataContainer: { numRows: () => rows.length, valueAt: (i, col) => rows[i][col] },
  };
}

test("Uma tabela da Biblioteca aceita negativos e frações e ignora filtros de outras fontes", () => {
  const other = library([["Norte", -4.125], ["Norte", -0.25], ["Norte", 0.375],
    ["Norte", null], ["Norte", NaN], ["Sul", 999]]);
  const domain = [-4.125, 999];
  const h = histogram(other, [range("Saldo", domain, [0, 100]), cities("Norte"),
    {...cities("Vila Exemplo"), dataId: [csv.id]}]);
  check(h, domain, [-4.125, -0.25, 0.375]);
});

test("A seleção explícita de Sem valor restringe o recorte aos registros sem categoria", () => {
  const table = library([[null, 10], [null, 15], ["Centro", 120], ["Outros", 2900]]);
  check(histogram(table, [range("Saldo", [10, 2900]), cities(null)]), [10, 2900], [10, 15]);
  check(histogram(table, [range("Saldo", [10, 2900]), cities(null, "Centro")]), [10, 2900], [10, 15, 120]);
});

test("A escala temporal usa as datas normalizadas da coluna importada", () => {
  const timestamps = [Date.UTC(2025, 4, 31), Date.UTC(2025, 5, 15), Date.UTC(2026, 11, 31)];
  const table = library([["A", 1, "31/05/2025"], ["A", 2, "15/06/2025"], ["B", 3, "31/12/2026"]]);
  table.fields[2].filterProps = {mappedValue: timestamps};
  const domain = [timestamps[0], timestamps[2]];
  const filter = range("Instante", domain, [timestamps[1], timestamps[2]], "timeRange");
  check(histogram(table, [filter, cities("A")]), domain, timestamps.slice(0, 2));
});

test("Um resultado vazio não conserva barras nem limites de uma seleção anterior", () => {
  const filters = [range("Inteiro", integerDomain), cities("Serra Fictícia"), range("Decimal", decimalDomain, [1.125, 2])];
  check(histogram(csv, filters), integerDomain, []);
});

test("O limite único de um grupo constante é preservado nas duas pontas da barra", () => {
  const table = library([["Leste", -2.5], ["Leste", -2.5], ["Oeste", 10]]);
  check(histogram(table, [range("Saldo", [-2.5, 10]), cities("Leste")]), [-2.5, 10], [-2.5, -2.5]);
});

test("Um campo constante na base inteira conserva o domínio original degenerado", () => {
  const table = library([["Leste", 0], ["Oeste", 0]]);
  check(histogram(table, [range("Saldo", [0, 0])]), [0, 0], [0, 0]);
});

test("Datas nativas e timestamps em milissegundos respeitam os outros filtros", () => {
  const time = Date.UTC(2022, 6, 31);
  const minute = 60_000;
  const a = time + minute;
  const b = time + 8 * minute;
  const c = time + 19 * minute;
  const table = library([["Leste", -2, new Date(a)], ["Leste", 0, b], ["Leste", 2, new Date(c)],
    ["Oeste", 0, time], ["Oeste", 2, time + 60 * minute]]);
  const domain = [time, time + 60 * minute];
  const filters = [cities("Leste"), range("Instante", domain, [b, c], "timeRange"), range("Saldo", [-2, 2], [-2, 0])];
  const h = histogram(table, filters, 1);
  assert.equal(h.axisScale, "time");
  check(h, domain, [a, b]);
  check(histogram(table, filters, 2), [-2, 2], [0, 2]);
});

test("Acima de 50 mil valores filtrados, todas as frequências e extremos continuam exatos", () => {
  const values = Array.from({length: 70_003}, (_, i) => i % 19);
  values[5] = -1_000;
  values[69_997] = 220.625;
  const table = library([...values.map(v => ["A", v]), ["B", -9_000], ["B", 30_000]]);
  const domain = [-9_000, 30_000];
  const filters = [range("Saldo", domain, [5, 9]), cities("A")];
  const result = histogram(table, filters);
  check(result, domain, values);
  assert.equal(result.observedCount, values.length);
  assert.deepEqual(histogram(table, [range("Saldo", domain, [11, 18]), cities("A")]), result);
});

test("Um grupo raro fora dos 50 mil índices de amostra continua integral e exato", () => {
  // Com 99.999 linhas, a antiga amostragem uniforme ficava somente nos pares.
  const indexes = Array.from({length: 99_999}, (_, i) => i);
  const previous = new Set(deterministicSampleIndexes(indexes, 50_000).indexes);
  const rare = new Map([[1, -1.25], [55_555, 0], [75_555, 2.5], [99_997, 2.5]]);
  for (const i of rare.keys()) assert.ok(!previous.has(i));
  const data = {
    id: randomUUID(),
    fields: [{name: "Município", type: "string"}, {name: "Saldo", type: "real"}],
    allIndexes: indexes,
    dataContainer: {
      numRows: () => indexes.length,
      valueAt: (i, col) => col === 0 ? (rare.has(i) ? "Ilha" : "Continente") : rare.get(i) ?? 1_000,
    },
  };
  const original = [-1.25, 1_000];
  const result = histogram(data, [range("Saldo", original, [0, 1]), cities("Ilha")]);
  check(result, original, [-1.25, 0, 2.5, 2.5]);
});
