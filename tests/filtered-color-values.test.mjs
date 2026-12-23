// node --experimental-strip-types --test tests/filtered-color-values.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { LayerClasses } from '@kepler.gl/layers';
import { processCsvData } from '@kepler.gl/processors';
import { KeplerTable } from '@kepler.gl/table';
import { generatePolygonFilter } from '@kepler.gl/utils';

import { filteredColorValues } from '../src/pages/Kepler/engine-adapter/filtered-color-values.ts';

const fixture = new URL('./fixtures/maono-histograma-sintetico.csv', import.meta.url);
const parsed = processCsvData(readFileSync(fixture, 'utf8'));
const id = 'importada';
const csv = { id, fields: parsed.fields, allData: parsed.rows };
const state = (table, filters = [], layers = []) => ({ datasets: { [id]: table }, filters, layers });
const values = (visState, name = 'Inteiro') => filteredColorValues(visState, id, name);
const filter = (name, type, value, extra) => ({ dataId: [id], name: [name], type, value, ...extra });
const cities = (...names) => filter('Município', 'multiSelect', names);
const range = (name, low, high, extra) => filter(name, 'range', [low, high], extra);

test('CSV do editor cruza município, faixa própria e outra faixa com limites inclusivos', () => {
  assert.equal(parsed.rows.length, 54);
  const municipality = cities('Vila Exemplo');
  const integers = range('Inteiro', 15, 20);
  const decimals = range('Decimal', 2.875, 4.125);
  const selected = state(csv, [integers, municipality, decimals]);
  assert.deepEqual(values(selected), [17, 18, 19, 20]);
  assert.deepEqual(values(selected, 'Decimal'), [2.875, 3.125, 3.375, 3.625]);
  assert.deepEqual(values(state(csv, [municipality, integers])), [15, 16, 17, 18, 19, 20]);
  assert.deepEqual(values(state(csv, [municipality, { ...integers, enabled: false }, decimals])),
    [17, 18, 19, 20, 21, 22]);
  assert.deepEqual(values(state(csv, [cities('Lago Modelo'), integers])), []);
  assert.equal(values(state(csv, [cities()])).length, 54);
});

test('Uma futura base conserva zeros, duplicatas e negativos e rejeita ausentes e valores inválidos', () => {
  const table = {
    fields: [{ name: 'Saldo', type: 'real' }, { name: 'Ativo', type: 'boolean' }],
    allData: [null, '8', -4.5, ' -2 ', '0', 8, 0, NaN, ' ', Infinity, -Infinity, undefined, 'erro', false]
      .map(Saldo => ({ Saldo, Ativo: false })).concat({ Saldo: 55, Ativo: true }),
  };
  const visible = state(table, [filter('Ativo', 'select', false)]);
  const result = values(visible, 'Saldo');
  assert.deepEqual(result, [-4.5, -2, 0, 0, 8, 8]);
  assert.ok(Object.isFrozen(result));
  assert.deepEqual(values(state(table, [range('Saldo', 8, 8)]), 'Saldo'), [8, 8]);
  assert.deepEqual(values(state({ ...table, allData: [] }), 'Saldo'), []);
});

test('Seleção multibase usa a coluna da base certa e descarta apenas filtros alheios ou pausados', () => {
  const shared = filter('outra', 'multiSelect', ['Lago Modelo'], {
    dataId: ['externa', id], name: ['cidade', 'Município'], fieldIdx: [4, 2],
  });
  const unrelated = { type: 'futuro', dataId: ['externa'] };
  const paused = { type: 'futuro', dataId: [id], enabled: false };
  assert.deepEqual(values(state(csv, [shared, unrelated, paused, range('Inteiro', 145, 175)])), [150, 160, 170]);
  assert.equal(values(state(csv, [{ ...paused, enabled: true }])), null);
  assert.equal(values(state(csv), 'ausente'), null);
  assert.equal(values(state(csv), 'Município'), null);
  assert.equal(values({ datasets: {} }), null);
});

test('Trocar as datas normalizadas invalida o recorte temporal e seu campo de cor', () => {
  const temporal = { name: 'Quando', type: 'timestamp', filterProps: { mappedValue: [3000, 1000, 2000] } };
  const table = {
    fields: [{ name: 'Inteiro', type: 'integer' }, temporal],
    allData: [[5, 'terceiro'], [7, 'primeiro'], [9, 'segundo']],
  };
  const vis = state(table, [filter('Quando', 'timeRange', [1000, 2000])]);
  assert.deepEqual(values(vis), [7, 9]);
  assert.deepEqual(values(vis, 'Quando'), [1000, 2000]);
  temporal.filterProps.mappedValue = [1000, 3000, 1000];
  assert.deepEqual(values(vis), [5, 9]);
  assert.deepEqual(values(vis, 'Quando'), [1000, 1000]);
});

test('Cache reutiliza a tabela no pan e no zoom, sem confiar no filteredIndex apenas de CPU', () => {
  let reads = 0;
  const rows = [[5], [10], [15], [20]];
  const table = {
    fields: [{ name: 'Inteiro', type: 'integer' }],
    filteredIndex: [0],
    dataContainer: { numRows: () => rows.length, valueAt(i, col) { reads++; return rows[i][col]; } },
  };
  const gpu = range('Inteiro', 10, 15, { gpu: true });
  const first = values(state(table, [gpu]));
  assert.deepEqual(first, [10, 15]);
  const count = reads;
  assert.ok(count > 0);
  for (let zoom = 2; zoom < 12; zoom++) {
    const moved = { ...state({ ...table }, [structuredClone(gpu)]), zoom };
    assert.equal(values(moved), first);
  }
  assert.equal(reads, count);
  gpu.value[1] = 20;
  assert.deepEqual(values(state(table, [gpu])), [10, 15, 20]);
  assert.ok(reads > count);
  table.allIndexes = [1, 2];
  assert.deepEqual(values(state(table, [gpu])), [10, 15]);
  table.allIndexes = [2, 3];
  assert.deepEqual(values(state(table, [gpu])), [15, 20]);
  table.dataContainer = { numRows: () => 4, valueAt: () => 11 };
  assert.deepEqual(values(state(table, [gpu])), [11, 11]);
  table.dataContainer.valueAt = i => {
    if (i === 3) throw new Error('linha indisponível');
    return 11;
  };
  assert.equal(values(state(table, [gpu])), null);
  table.dataContainer.valueAt = () => 13;
  assert.deepEqual(values(state(table, [gpu])), [13, 13]);
});

test('Uma classe rara fora dos antigos índices de amostra mantém todos os seus valores', () => {
  const rare = new Map([[1, 2.25], [55_555, 2.25], [75_555, -11], [99_997, 0]]);
  const table = {
    fields: [{ name: 'Inteiro', type: 'real' }, { name: 'Grupo', type: 'string' }],
    dataContainer: {
      numRows: () => 99_999,
      valueAt(i, col) {
        if (col === 1) return rare.has(i) ? 'raro' : 'comum';
        return rare.get(i) ?? 100;
      },
    },
  };
  assert.deepEqual(values(state(table, [filter('Grupo', 'multiSelect', ['raro'])])), [-11, 0, 2.25, 2.25]);
  assert.equal(values(state(table)).length, 99_999);
});

test('Camada nativa cruza polígono e faixa própria e invalida a série ao editar a área ou as posições', async () => {
  const table = new KeplerTable({ info: { id }, color: [30, 90, 140] });
  await table.importData({ data: processCsvData(
    'lng,lat,lng2,lat2,Inteiro\n1,1,8,8,10\n2,2,9,9,20\n4,4,3,3,30\n8,8,4,4,40\n9,9,5,5,50',
  ) });
  const points = new LayerClasses.point({
    id: 'pontos', label: 'Pontos da importação', dataId: id,
    columns: { lng: { value: 'lng', fieldIdx: 0 }, lat: { value: 'lat', fieldIdx: 1 } },
  });
  const square = low => [[[low, low], [low + 5, low], [low + 5, low + 5], [low, low + 5], [low, low]]];
  const area = generatePolygonFilter([points], {
    type: 'Feature', id: 'recorte', properties: {},
    geometry: { type: 'Polygon', coordinates: square(0) },
  });
  const own = range('Inteiro', 20, 40);
  const selection = state(table, [area, own], [points]);
  const before = table.filteredIndex;
  const first = values(selection);
  assert.deepEqual(first, [20, 30]);
  assert.equal(values({ ...selection, zoom: 14 }), first);
  area.value.geometry.coordinates = square(6);
  assert.deepEqual(values(selection), [40]);
  points.config.columns.lng = { value: 'lng2', fieldIdx: 2 };
  points.config.columns.lat = { value: 'lat2', fieldIdx: 3 };
  assert.deepEqual(values(selection), [20]);
  assert.deepEqual(values(state(table, [{ ...area, enabled: false }, own], [points])), [20, 30, 40]);
  assert.equal(values(state(table, [area])), null);
  const accessor = points.getPositionAccessor;
  points.getPositionAccessor = container => {
    const position = accessor(container);
    return row => {
      if (row.index === 3) throw new Error('posição indisponível');
      return position(row);
    };
  };
  assert.equal(values(selection), null);
  assert.equal(table.filteredIndex, before);
});
