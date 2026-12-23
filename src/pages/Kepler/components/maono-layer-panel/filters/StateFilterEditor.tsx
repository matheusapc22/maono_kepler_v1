type Props = {
  domain: readonly string[];
  value: readonly string[];
  onChange: (codes: string[]) => void;
};

export default function StateFilterEditor({ domain, value, onChange }: Props) {
  const selected = new Set(value);
  function toggle(code: string) {
    onChange(domain.filter(uf => uf === code ? !selected.has(uf) : selected.has(uf)));
  }

  return <div className="maono-filter-editor maono-state-filter">
    <div className="maono-filter-category__summary">
      <strong aria-live="polite">{!selected.size ? "Todas as UFs" :
        selected.size === 1 ? "1 UF selecionada" : selected.size + " UFs selecionadas"}</strong>
      {selected.size > 0 &&
        <button type="button" onClick={() => onChange([])}>Limpar seleção</button>}
    </div>
    <div className="maono-state-filter__options" role="group" aria-label="Unidades da Federação">
      {domain.map(code => <label key={code}>
        <input type="checkbox" checked={selected.has(code)} value={code} onChange={() => toggle(code)} />
        <span>{code}</span>
      </label>)}
    </div>
    {selected.size < domain.length &&
      <button type="button" className="maono-filter-editor__reset" onClick={() => onChange([...domain])}>
        Selecionar todas as UFs
      </button>}
  </div>;
}
