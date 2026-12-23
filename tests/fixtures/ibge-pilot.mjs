// Original two-municipality catalog. The local JS service now serves Brazil.
export const IBGE_PILOT = Object.freeze({
  dataset: 'setores', revision: 'ibge2022-59b893faf81e3951',
  label: 'IBGE · Censo 2022 · Setores censitários de Aracaju e São Cristóvão (SE)',
  source: 'IBGE', year: 2022, count: 1363,
  fields: Object.freeze(['cd_setor','cd_mun','nm_mun','situacao','populacao','domicilios','area_km2','densidade']),
});
