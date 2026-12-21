import type { MapPanelContextValue } from "../../map-panel/types";

export type CatalogMapLoad = { unverifiedTerritory?: true; savedConfig?: unknown; organizationId?: number; slug: string; projectId: string | number | null; revision: number | null };
type Destination = { actor: string; organization: string; project: string; slug: string; revision: number };
type Transfer = Destination & { token: string; deadline: number };
let next: Transfer | null = null;

// Only an opaque marker travels with the router. The identity and intent stay in
// this tab's JS lifetime and are consumed once, including on a mismatched return.
export function prepareCatalogReturn(destination: Destination) {
  const token = crypto.randomUUID();
  next = { ...destination, token, deadline: Date.now() + 120000 };
  return { maonoCatalogReturn: token };
}

export function takeCatalogReturn(
  marker: unknown, route: string, actor: unknown, context: MapPanelContextValue,
  loaded: CatalogMapLoad, authorized: boolean,
) {
  const ticket = next;
  if (!ticket || ticket.token !== marker) return false;
  next = null;
  return authorized && Date.now() < ticket.deadline && !!ticket.project && ticket.revision > 0 &&
    route === "/projects/" + encodeURIComponent(ticket.slug) + "/edit" &&
    String(actor) === ticket.actor && String(context.organization?.id) === ticket.organization &&
    context.mode === "editor" && context.allowed && context.capabilities.importData === true &&
    context.capabilities.createLayer === true &&
    context.project?.slug === ticket.slug && String(context.project.id) === ticket.project &&
    (context.version ?? ticket.revision) === ticket.revision &&
    (context.project.configRevision ?? ticket.revision) === ticket.revision &&
    loaded.slug === ticket.slug && String(loaded.projectId) === ticket.project && loaded.revision === ticket.revision;
}

export function catalogSaveBlock(context: MapPanelContextValue) {
  const { capabilities, limits } = context;
  if (context.mode !== "create" || context.project || !context.allowed ||
      !capabilities.saveMap || !capabilities.createProject || !capabilities.importData) {
    return "Você precisa de permissão para criar e salvar projetos.";
  }
  if (limits && limits.projects.remaining <= 0) return "A organização atingiu o limite de projetos.";
  if (limits && limits.storageMb.remaining <= 0) return "A organização está sem espaço para salvar este projeto.";
  return null;
}
