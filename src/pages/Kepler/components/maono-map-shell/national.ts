// A API nacional tem seu próprio projeto no simulador local do Maps.
export const NATIONAL = typeof window === 'undefined'
  ? typeof process !== 'undefined' && process.env.MAONO_PROJETO_BR === '1'
  : window.location.hostname === '127.0.0.1' && ['4196','4197'].includes(window.location.port);
