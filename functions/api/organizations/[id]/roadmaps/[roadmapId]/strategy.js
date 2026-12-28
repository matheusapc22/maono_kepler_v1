import { jsonResponse } from '../../../../../_lib/http.js';
import { ManagementError } from '../../../../../_lib/organization-management-contract.js';
import { readStrategy } from '../../../../../_lib/roadmap-strategy.js';

const reply = (data, status = 200) => jsonResponse(data, {
  status, headers: { 'Cache-Control': 'private, no-store', Allow: 'GET' },
});

export async function onRequest(context) {
  if (context.request.method !== 'GET') {
    return reply({ ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Somente consulta.' }, 405);
  }
  try {
    return reply({ ok: true, ...await readStrategy(context) });
  } catch (error) {
    if (error instanceof ManagementError || error?.code === 'UNAUTHORIZED') {
      return reply({ ok: false, code: error.code, error: error.message }, error.status);
    }
    return reply({ ok: false, code: 'STRATEGY_UNAVAILABLE', error: 'Estratégia indisponível.' }, 503);
  }
}
