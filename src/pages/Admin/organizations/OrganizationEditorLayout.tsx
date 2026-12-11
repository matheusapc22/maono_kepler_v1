import {useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {MaonoSelect} from '../../../components/selection/MaonoSelect';
import AdminIcon from '../components/AdminIcon';

import {organizationSection, sections} from './organization-sections';

export function OrganizationNavigation({current, onChange, disabled, roadmapEnabled}: {
  current: string; onChange: (key: string) => void; disabled: boolean; roadmapEnabled: boolean;
}) {
  const available = sections.filter(section => section.key !== 'roadmap' || roadmapEnabled);
  return <nav className="aog-editor-navigation" aria-label="Gestão da organização">
    <div className="aog-section-links">
      {available.map(section => <button key={section.key} type="button" disabled={disabled}
        aria-current={current === section.key ? 'page' : undefined} onClick={() => onChange(section.key)}>
        <AdminIcon name={section.icon}/><span>{section.label}</span>
      </button>)}
    </div>
    <div className="aog-section-select">
      <MaonoSelect aria-label="Seção da organização" value={current} disabled={disabled}
        onChange={event => onChange(event.target.value)}>
        {available.map(section => <option key={section.key} value={section.key}>{section.label}</option>)}
      </MaonoSelect>
    </div>
  </nav>;
}

export function OrganizationEditorFooter({tab, disabled, children}: {
  tab: string; disabled: boolean; children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const help = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const section = organizationSection(tab);
  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !help.current?.contains(event.target)) setOpen(false);
    }
    function dismissEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || !help.current?.closest('dialog')?.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({preventScroll: true});
    }
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape, true);
    };
  }, [open]);
  return <>
    <div className="aog-section-help" ref={help}>
      <button ref={trigger} type="button" aria-label={'Ajuda de ' + section.label} disabled={disabled}
        aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>?</button>
      <div id={panelId} role="region" aria-label={'Orientações de ' + section.label} hidden={!open}>
        <strong>{section.label}</strong><p>{section.help}</p>
      </div>
    </div>
    {children}
  </>;
}
