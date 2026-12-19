import assert from 'node:assert/strict';
import test from 'node:test';
import { isTicketLink, leaveTicketUrl, readTicketNavigation, rememberTicketFilters, shareTicketQueryUrl, ticketEntryUrl, ticketNavigationUrl, ticketQueueAge } from '../src/pages/Projects/components/ticket-navigation.ts';
test('normal addresses contain only the view, optional detail and unrelated navigation', () => {
  const href = ticketNavigationUrl('https://local.test/projects?tab=tickets&cc_org=999&cc_q=old&cc_shared=1#central', 'calendar', 123);
  assert.equal(href, 'https://local.test/projects?tab=tickets&cc_view=calendar&cc_ticket=123#central');
});
test('explicit sharing whitelists applied filters, excluding unrelated data and detail', () => {
  const filters = { q:'água & mapa', status:'in_review', priority:'high', assigneeId:'unassigned', from:'2026-09-01', to:'2026-09-30', sort:'due_asc', overdueOnly:true };
  const url = shareTicketQueryUrl('https://local.test/projects?tab=tickets&cc_org=999&cc_ticket=123#central', { ...filters, org: '999', snapshot: 'private' }, 'calendar');
  const target = new URL(url);
  assert.equal(target.pathname, '/projects');
  assert.equal(target.hash, '');
  assert.deepEqual([...target.searchParams.keys()].sort(), ['cc_view', 'cc_shared', ...Object.keys(filters).map(key => 'cc_' + key)].sort());
  assert.deepEqual(readTicketNavigation(url), {filters, view:'calendar', ticketId:null});
});
test('a shared query replaces every local filter, including an empty query, with isolated session scopes', () => {
  const base = 'https://local.test/projects?cc_view=list';
  const defaults = readTicketNavigation(base).filters;
  const local = { ...defaults, q:'A', status:'closed', overdueOnly:true };
  rememberTicketFilters('user1/org1', local);
  assert.deepEqual(readTicketNavigation(base, 'user1/org1').filters, local);
  assert.deepEqual(readTicketNavigation(base, 'user1/org2').filters, defaults);
  assert.deepEqual(readTicketNavigation(base, 'user2/org1').filters, defaults);
  assert.deepEqual(readTicketNavigation(base + '&cc_q=B', 'user1/org1').filters, { ...defaults, q:'B' });
  assert.deepEqual(readTicketNavigation(shareTicketQueryUrl(base, defaults, 'list'), 'user1/org1').filters, defaults);
  assert.deepEqual(readTicketNavigation(base + '&cc_ticket=123', 'user1/org1').filters, local);
  rememberTicketFilters('user1/org1', defaults);
  assert.deepEqual(readTicketNavigation(base, 'user1/org1').filters, defaults);
});
test('URL validates identity, dates and enum inputs',()=>{
 const result=readTicketNavigation('https://local.test/?cc_from=2026-02-31&cc_status=sql&cc_ticket=-1&cc_assigneeId=evil&cc_view=other');
 assert.equal(result.ticketId,null);assert.equal(result.filters.from,'');assert.equal(result.filters.status,'');assert.equal(result.filters.assigneeId,'');assert.equal(result.view,'list');
});
test('only the view is required, including list, and exiting removes Central parameters', () => {
  const home = 'https://local.test/projects?tab=example#central';
  assert.equal(isTicketLink(new URL(home)), false);
  for (const view of ['list', 'kanban', 'calendar']) {
    const url = ticketNavigationUrl(home, view, null);
    assert.equal(url, 'https://local.test/projects?tab=example&cc_view=' + view + '#central');
    assert.equal(isTicketLink(new URL(url)), true);
    assert.equal(leaveTicketUrl(url), home);
  }
});
test('a legacy or stale entry can discard filters and detail but never select an organization', () => {
  const base = 'https://local.test/projects?cc_view=kanban&cc_ticket=12&cc_status=new';
  const clean = 'https://local.test/projects?cc_view=kanban';
  assert.equal(ticketEntryUrl(base, '1', false).href, base);
  assert.equal(ticketEntryUrl(base, '1', true).href, clean);
  assert.equal(ticketEntryUrl(base + '&cc_org=1', '1', false).href, base);
  for (const value of ['2','0','bad','','1&cc_org=2']) {
    assert.equal(ticketEntryUrl(base + '&cc_org=' + value, '1', false).href, clean);
  }
  assert.equal(ticketEntryUrl('https://local.test/projects?cc_org=2', '', false).search, '?cc_view=list');
  assert.equal(ticketEntryUrl('https://local.test/projects?cc_ticket=123', '1', false).search, '?cc_ticket=123&cc_view=list');
});
test('queue age distinguishes unobserved history from observed zero age',()=>{
 assert.equal(ticketQueueAge(null),'Início não observado');assert.equal(ticketQueueAge('bad'),'Início não observado');
 assert.equal(ticketQueueAge('2026-09-01T00:00:00Z',Date.parse('2026-09-03T12:00:00Z')),'2 d na fila');
});
