import { jsonResponse } from './http.js';
import { check, ManagementError } from './organization-management-contract.js';

async function body(request) {
  const url = new URL(request.url);
  check(!url.search, 'Parâmetros não permitidos.', 400, 'STRATEGY_INVALID_EDIT');
  check(request.headers.get('Origin') === url.origin && request.headers.get('X-Maono-Strategy') === '1'
    && !['cross-site', 'same-site'].includes(request.headers.get('Sec-Fetch-Site')),
  'Origem da operação inválida.', 403, 'STRATEGY_ORIGIN_DENIED');
  check(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() === 'application/json',
    'Use JSON nesta operação.', 415, 'STRATEGY_CONTENT_TYPE');
  const reader = request.body?.getReader();
  check(reader, 'Corpo ausente.', 400, 'STRATEGY_INVALID_EDIT');
  const bytes = new Uint8Array(65536);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > bytes.length) {
        await reader.cancel();
        throw new ManagementError('Edição muito grande.', 413, 'STRATEGY_TOO_LARGE');
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))); }
  catch { throw new ManagementError('JSON inválido.', 400, 'STRATEGY_INVALID_EDIT'); }
}

// Read-only unless the route explicitly supplies an E1 write contract.
export async function strategyEndpoint(context, read, write) {
  const reply = (data, status = 200) => jsonResponse(data, {
    status, headers: { 'Cache-Control': 'private, no-store', Allow: write ? 'GET, POST' : 'GET' },
  });
  try {
    if (context.request.method === 'GET') return reply({ ok: true, ...await read(context) });
    if (write && context.request.method === 'POST') return reply({ ok: true, ...await write(context, await body(context.request)) });
    return reply({ ok: false, code: 'METHOD_NOT_ALLOWED', error: write ? 'Método não permitido.' : 'Somente consulta.' }, 405);
  } catch (error) {
    if (error instanceof ManagementError || error?.code === 'UNAUTHORIZED') {
      return reply({ ok: false, code: error.code, error: error.message }, error.status);
    }
    return reply({ ok: false, code: 'STRATEGY_UNAVAILABLE', error: 'Estratégia indisponível.' }, 503);
  }
}
