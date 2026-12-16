import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {CreateForm} from '../../../src/pages/Admin/organizations/CreateOrganizationForm';

export function Fixture(){
  const [submitted,setSubmitted]=useState<Record<string,unknown>|null>(null);
  return <main><CreateForm busy={false} onSubmit={setSubmitted}/>
    <pre data-testid="central-registration-payload">{JSON.stringify(submitted)}</pre></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
