import { createContext, useContext } from 'react';
import type { SetURLSearchParams } from 'react-router';

type AdminQuery = [URLSearchParams, SetURLSearchParams];
export const AdminQueryContext = createContext<AdminQuery | null>(null);

export function useAdminParams() {
  const value = useContext(AdminQueryContext);
  if (!value) throw new Error('A consulta administrativa exige uma sessão ativa.');
  return value;
}
