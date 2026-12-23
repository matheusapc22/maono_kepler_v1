import test from 'node:test';
import assert from 'node:assert/strict';
import { LAB_PAGE_ALLOWED, LAB_SAVE_ENABLED, labPageAllowed, labSaveEnabled }
  from '../src/pages/Kepler/components/maono-map-shell/project-save-client.ts';
import { catalogScope } from '../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts';

const hostname = 'mapas.hml.example.test';
const origin = 'https://' + hostname;
const hml = { mode: 'homologacao', origin, appOrigin: origin };

function denied(host, page) {
  assert.equal(labPageAllowed(host, page), false, host);
  assert.equal(labSaveEnabled(host, 'true', 'true', page), false, host);
}

test('sem navegador ou sem configuração de homologação a origem remota fica desligada', () => {
  assert.equal(LAB_PAGE_ALLOWED, false);
  assert.equal(LAB_SAVE_ENABLED, false);
  denied(hostname);
  denied(hostname, { origin });
  denied(hostname, { mode: 'homologacao', origin });
  denied(hostname, { mode: 'homologacao', appOrigin: origin });
  for (const mode of [undefined, 'local', '', 'production', 'preview', 'HOMOLOGACAO', 'homologacao ']) {
    denied(hostname, { ...hml, mode });
  }
});

test('as três origens de laboratório continuam locais e não ativam uma configuração remota', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const local = { mode: 'local', origin: 'http://' + host + ':8788' };
    assert.equal(labPageAllowed(host), true);
    assert.equal(labSaveEnabled(host, 'true', 'true', local), true);
    denied(host, { ...local, mode: 'production' });
    denied(host, { ...local, mode: 'homologacao' });
    denied(host, { ...local, appOrigin: origin });
  }
});

test('a homologação usa a origem exata e conserva as duas chaves independentes', () => {
  assert.equal(labPageAllowed(hostname, hml), true);
  assert.equal(labSaveEnabled(hostname, 'true', 'true', hml), true);
  for (const flag of [true, 1, undefined, 'TRUE', '', 'false', 'true ']) {
    assert.equal(labSaveEnabled(hostname, flag, 'true', hml), false);
    assert.equal(labSaveEnabled(hostname, 'true', flag, hml), false);
  }
});

test('outros domínios, portas e origens não canônicas não habilitam a interface', () => {
  for (const other of ['maono.example', 'outro.' + hostname, hostname + '.test', hostname + '.']) {
    denied(other, { ...hml, origin: 'https://' + other });
  }
  for (const value of ['http://' + hostname, origin + '/', origin + ':443', origin + ':8443',
    origin + '?x', origin + '#mapa', origin + '/maps', 'https://user@' + hostname,
    'https://*.' + hostname, origin.toUpperCase(), origin + ' ', ' ' + origin]) {
    denied(hostname, { ...hml, appOrigin: value });
    denied(hostname, { ...hml, appOrigin: value, origin: value });
  }
});

test('a configuração remota exige um nome DNS válido fora da rede local', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]', '192.168.0.10', 'app', 'maps.local',
    'maps.localhost', 'maps.internal', '-maps.test', 'maps-.test', 'apps..test', 'maps_a.test',
    'a'.repeat(64) + '.test', 'a'.repeat(62).concat('.').repeat(4) + 'test']) {
    const value = 'https://' + host;
    denied(host, { mode: 'homologacao', origin: value, appOrigin: value });
  }
});

test('a origem aprovada não substitui a identidade, organização e autorização do catálogo', () => {
  const session = { authenticated: true, health: 'healthy', user: { id: 1 }, activeOrganization: { id: 2 } };
  const context = { organization: { id: 2 }, mode: 'create', allowed: true, capabilities: { importData: true } };
  const scope = (page, user, editor) => catalogScope(labPageAllowed(hostname, page), user, editor, undefined, false).status;
  assert.equal(scope(hml, session, context), 'draft');
  assert.equal(scope({}, session, context), 'off');
  assert.equal(scope(hml, { ...session, authenticated: false }, context), 'blocked');
  assert.equal(scope(hml, { ...session, switchingOrganization: true }, context), 'blocked');
  assert.equal(scope(hml, session, { ...context, organization: { id: 3 } }), 'blocked');
  assert.equal(scope(hml, session, { ...context, allowed: false }), 'blocked');
});
