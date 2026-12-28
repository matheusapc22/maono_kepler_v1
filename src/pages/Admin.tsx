import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { useSession, type MaonoUser } from "../auth/session.ts";
import { StaticLoadingText, useInitialLoadingPresentation } from "../components/loading";
import { AdminPageSkeleton, LoadingStatus, Skeleton } from "../components/loading/Skeleton";
import { isRegionAccessDenied, isRegionAuthenticationError } from "../components/loading/region-loading-policy";
import { useSkeletonCount } from "../components/loading/useSkeletonCount";
import { parseJsonResponse } from "../lib/api-transport";
import { normalizeUserError } from "../lib/user-error-catalog";
import "./Projects/projects.css";
import "./Admin/admin.css";
import AdminUserManager from "./Admin/components/AdminUserManager";
import AdminSidebar from "./Admin/components/AdminSidebar";
import AdminOverview from "./Admin/components/AdminOverview";
import AdminRequests from "./Admin/components/AdminRequests";
import AdminAudit from "./Admin/components/AdminAudit";
import AdminSystem from "./Admin/components/AdminSystem";
import AdminIcon, { type AdminIconName } from "./Admin/components/AdminIcon";
import "./Admin/admin-workspace.css";
import AdminOrganizationsSection from "./Admin/organizations/AdminOrganizationsSection";
import AdminProjects from "./Admin/components/AdminProjects";
import { AdminQueryInventory, AdminQueryLink, AdminQueryProvider } from "./Admin/AdminQueryProvider";
import { useAdminParams } from "./Admin/useAdminParams";
import { adminPath, adminSection } from "./Admin/admin-query-session";
import type { AdminProject } from "./Admin/components/admin-projects-model";

import { GlobalPanel } from "./RoadmapPanel/RoadmapPanel";
import PanelAccess from "./RoadmapPanel/PanelAccess";

type AdminSection = "roadmapPanel" | "roadmapAccess" | "overview" | "organizations" | "users" | "projects" | "requests" | "audit" | "system";

type AdminOrganization = {
  id: number;
  name: string;
  slug: string;
  description?: string;
  dropboxRootPath?: string;
  active?: boolean;
  fileCount?: number;
  projectCount?: number;
  userCount?: number;
};

type AdminUser = {
  id: number;
  email: string;
  name?: string;
  role: string;
  active?: boolean;
  projectCount?: number;
  organizations?: Array<{
    id: number;
    name: string;
    slug: string;
    accessLevel: string;
    active?: boolean;
  }>;
};

type AdminAccess = {
  id: number;
  accessLevel: string;
  user?: AdminUser;
  project?: AdminProject;
};

async function readJson(response: Response) {
  const data = await parseJsonResponse<any>(response);
  if (data?.ok === false) {
    throw new Error("Não foi possível concluir a requisição administrativa.");
  }
  return data;
}

function normalizeRole(role?: string) {
  return String(role || "").trim().toLowerCase();
}

function roleLabel(role?: string) {
  const normalized = normalizeRole(role);
  if (normalized === "super_admin") return "Super Admin";
  if (normalized === "admin") return "Admin";
  if (normalized === "owner" || normalized === "client") return "Owner";
  if (normalized === "editor") return "Editor";
  if (normalized === "viewer") return "Viewer";
  return role || "Usuário";
}

function sectionTitle(section: AdminSection) {
  return {
    overview: "Painel Admin",
    roadmapPanel: "Roadmaps consolidados",
    roadmapAccess: "Acessos ao painel de Roadmaps",
    organizations: "Gestão de Organizações",
    users: "Usuários e Permissões",
    projects: "Projetos e Mapas",
    requests: "Solicitações",
    audit: "Auditoria",
    system: "Sistema",
  }[section];
}

function statusLabel(active?: boolean) {
  return active === false ? "Inativo" : "Ativo";
}

type AdminRegionKey = "projects" | "organizations" | "users" | "access";
type AdminRegionState = { pending: boolean; loaded: boolean; error: string; retryable?: boolean };
const initialRegions = (): Record<AdminRegionKey, AdminRegionState> => ({
  projects: { pending: true, loaded: false, error: "" },
  organizations: { pending: true, loaded: false, error: "" },
  users: { pending: true, loaded: false, error: "" },
  access: { pending: true, loaded: false, error: "" },
});
const regionLabels: Record<string, string> = { projects: "Projetos", organizations: "Organizações", users: "Usuários", access: "Acessos" };

const AdminPage: React.FC = () => {
  const { authenticated, loading, user, logout, activeOrganization } = useSession();
  const [params] = useSearchParams();
  const location = useLocation();
  const accessKey = authenticated ? JSON.stringify([user?.id, user?.role, user?.permissions, user?.deniedPermissions, user?.scopes]) : null;
  const previousAccess = useRef<string | null>(null);
  const accessChanged = previousAccess.current !== null && previousAccess.current !== accessKey;
  useEffect(() => { previousAccess.current = accessKey; }, [accessKey]);
  if (loading && !authenticated) return <AdminPageSkeleton section={params.get("section") || "overview"} />;
  if (!authenticated) return <Navigate to="/login?next=/admin" replace />;
  if (normalizeRole(user?.role) !== "super_admin") return <Navigate to="/projects" replace />;
  if (accessChanged && (location.state?.adminEntry || location.state?.organizationDeletionReceipt || params.size > 1)) {
    return <Navigate to={adminPath(params)} replace />;
  }
  // Only access-context changes remount the workspace; ordinary refreshes keep
  // inputs, selection and revealed content intact. No prior-context data leaks.
  // Global organization management does not change scope when deletion selects
  // another active organization. Still discard state on actor/authorization changes.
  const globalOrganizations = import.meta.env.VITE_ORGANIZATION_MANAGEMENT_V1 === "true" && params.get("section") === "organizations";
  const organizationContext = globalOrganizations ? null : [user?.activeOrganizationId, user?.organizationId, user?.organization_id];
  const contextKey = JSON.stringify([user?.id, user?.role, organizationContext, user?.permissions, user?.deniedPermissions, user?.scopes]);
  return <AdminQueryProvider actor={String(user?.id ?? "")} organization={String(activeOrganization?.id ?? user?.activeOrganizationId ?? user?.organizationId ?? user?.organization_id ?? "")}>
    <AdminWorkspace key={contextKey} user={user} logout={logout} />
  </AdminQueryProvider>;
};

function AdminWorkspace({ user, logout }: { user: MaonoUser | null; logout: () => Promise<void> }) {
  const navigate = useNavigate();
  const [params] = useAdminParams();
  const section = adminSection(params);
  const organizationsWorkspace = import.meta.env.VITE_ORGANIZATION_MANAGEMENT_V1 === "true" && section === "organizations";
  const [projects, setProjects] = useState<AdminProject[]>([]);
  const [organizations, setOrganizations] = useState<AdminOrganization[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [, setAccess] = useState<AdminAccess[]>([]);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [regions, setRegions] = useState(initialRegions);
  const [usersAccessEpoch, setUsersAccessEpoch] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const handleMessage = useCallback((kind: "error" | "success", text: string) => {
    setError(kind === "error" ? text : "");
    setSuccess(kind === "success" ? text : "");
  }, []);
  const requestRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const isSuperAdmin = normalizeRole(user?.role) === "super_admin";
  const isRefreshing = Object.values(regions).some(region => region.pending);
  const { structurePending } = useInitialLoadingPresentation({
    pending: isRefreshing, hasData: Object.values(regions).some(region => region.loaded),
    scopeKey: "admin-structure", failed: Boolean(error) || Object.values(regions).some(region => Boolean(region.error)),
  });
  const projectPresentation = useInitialLoadingPresentation({ pending: regions.projects.pending, hasData: regions.projects.loaded, scopeKey: "admin-projects", failed: Boolean(error || regions.projects.error) });
  const organizationPresentation = useInitialLoadingPresentation({ pending: regions.organizations.pending, hasData: regions.organizations.loaded, scopeKey: "admin-organizations", failed: Boolean(error || regions.organizations.error) });
  const userPresentation = useInitialLoadingPresentation({ pending: regions.users.pending, hasData: regions.users.loaded, scopeKey: "admin-users", failed: Boolean(error || regions.users.error) });
  const presentationPending = projectPresentation.contentPending || organizationPresentation.contentPending || userPresentation.contentPending;

  const refreshAdminData = useCallback(async () => {
    if (organizationsWorkspace) {
      controllerRef.current?.abort();
      requestRef.current += 1;
      setRegions(current => Object.fromEntries(Object.keys(current).map(key => [key, { pending: false, loaded: false, error: "" }])) as Record<AdminRegionKey, AdminRegionState>);
      return true;
    }
    const revision = ++requestRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const isCurrent = () => revision === requestRef.current && !controller.signal.aborted;
    setError("");
    setRegions(current => Object.fromEntries(Object.entries(current).map(([key, state]) => [key, { ...state, pending: true, error: "" }])) as Record<AdminRegionKey, AdminRegionState>);

    const read = (path: string) => fetch(path, {
      credentials: "include", headers: { Accept: "application/json" }, signal: controller.signal,
    }).then(readJson);
    // Start every independently authorized request before awaiting any result.
    const projectsRead = read("/api/admin/projects");
    const accessRead = read("/api/admin/access");
    const usersRead = read("/api/admin/users");
    const organizationsRead = read("/api/admin/organizations");
    const loadRegion = async (key: AdminRegionKey, request: Promise<any>, commit: (data: any) => void) => {
      try {
        const data = await request;
        if (!isCurrent()) return false;
        commit(data);
        setRegions(current => ({ ...current, [key]: { pending: false, loaded: true, error: "" } }));
        return true;
      } catch (err) {
        if (!isCurrent()) return;
        const denied = isRegionAccessDenied(err) || Number((err as { status?: unknown })?.status) === 404;
        const sessionLost = isRegionAuthenticationError(err);
        if (sessionLost) {
          // Session loss invalidates the entire batch, including companions
          // that may resolve successfully after this response.
          requestRef.current += 1;
          controller.abort();
          controllerRef.current = null;
          setProjects([]); setOrganizations([]); setUsers([]); setAccess([]);
          setUsersAccessEpoch(current => current + 1);
          setError(normalizeUserError(err).message);
          setSuccess("");
          setRegions(current => Object.fromEntries(Object.keys(current).map(region => [region, { pending: false, loaded: false, error: "" }])) as Record<AdminRegionKey, AdminRegionState>);
          return;
        }
        if (denied) {
          // A denied read is not valid cached content for this authorization.
          if (key === "projects") setProjects([]);
          if (key === "organizations") setOrganizations([]);
          if (key === "users") { setUsers([]); setUsersAccessEpoch(current => current + 1); }
          if (key === "access") setAccess([]);
        }
        const presentation = normalizeUserError(err);
        setRegions(current => ({ ...current, [key]: { ...current[key], pending: false, loaded: denied ? false : current[key].loaded, error: presentation.message, retryable: !denied && presentation.retryable === true } }));
      }
    };
    const results = await Promise.allSettled([
      loadRegion("projects", projectsRead, data => {
        if (!Array.isArray(data.projects) || data.projects.some((item: unknown) => !item || typeof item !== "object")) throw Object.assign(new Error("Resposta administrativa inválida."), { status: 502 });
        setProjects(data.projects);
      }),
      loadRegion("access", accessRead, data => setAccess(data.access || [])),
      // Preserve the existing users endpoint precedence, including [] being
      // authoritative. Access users are only a successful-response fallback.
      loadRegion("users", usersRead.then(async usersData => {
        const collection = usersData.users === undefined ? (await accessRead).users : usersData.users;
        if (!Array.isArray(collection) || collection.some((item: unknown) => !item || typeof item !== "object")) throw Object.assign(new Error("Resposta administrativa inválida."), { status: 502 });
        return collection;
      }), setUsers),
      loadRegion("organizations", organizationsRead, data => {
        if (!Array.isArray(data.organizations) || data.organizations.some((item: unknown) => !item || typeof item !== "object")) throw Object.assign(new Error("Resposta administrativa inválida."), { status: 502 });
        setOrganizations(data.organizations);
      }),
    ]);
    if (isCurrent()) controllerRef.current = null;
    return results.every(result => result.status === "fulfilled" && result.value === true);
  }, [organizationsWorkspace]);

  useEffect(() => {
    void refreshAdminData();
    return () => {
      requestRef.current += 1;
      controllerRef.current?.abort();
    };
  }, [refreshAdminData]);

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  const activeProjects = useMemo(() => projects.filter((item) => item.active !== false), [projects]);
  const activeOrganizations = useMemo(() => organizations.filter((item) => item.active !== false), [organizations]);
  const activeUsers = useMemo(() => users.filter((item) => item.active !== false), [users]);
  const totalFiles = useMemo(() => organizations.reduce((sum, org) => sum + Number(org.fileCount || 0), 0), [organizations]);

  const navItems: Array<{ section: AdminSection; label: string; icon: AdminIconName }> = [
    { section: "overview", label: "Painel", icon: "dashboard" },
    { section: "organizations", label: "Gestão de Organizações", icon: "building" },
    { section: "users", label: "Usuários e Permissões", icon: "users" },
    { section: "projects", label: "Projetos e Mapas", icon: "map" },
    { section: "requests", label: "Solicitações", icon: "request" },
    { section: "audit", label: "Auditoria", icon: "audit" },
    { section: "roadmapPanel", label: "Roadmaps consolidados", icon: "dashboard" },
    { section: "roadmapAccess", label: "Acessos ao painel", icon: "users" },
    { section: "system", label: "Sistema", icon: "settings" },
  ];

  function setSection(value: AdminSection) {
    navigate("/admin?section=" + value);
  }

  function renderOverview() {
    return (
      <AdminOverview
        structurePending={structurePending}
        onSection={setSection}
        metrics={[
          { label: "Organizações", available: organizations.every(item => typeof item.active === "boolean"), value: activeOrganizations.length, icon: "building", state: regions.organizations, contentPending: organizationPresentation.contentPending },
          { label: "Projetos", available: projects.every(item => typeof item.active === "boolean"), value: activeProjects.length, icon: "map", state: regions.projects, contentPending: projectPresentation.contentPending },
          { label: "Usuários", available: users.every(item => typeof item.active === "boolean"), value: activeUsers.length, icon: "users", state: regions.users, contentPending: userPresentation.contentPending },
          { label: "Arquivos", available: organizations.every(org => typeof org.fileCount === "number" && Number.isSafeInteger(org.fileCount) && org.fileCount >= 0), value: totalFiles, icon: "file", state: regions.organizations, contentPending: organizationPresentation.contentPending },
        ]}
      />
    );
  }

  function renderOrganizations() {
    return (
      <section className="mm-card mm-section-card">
        <h2><StaticLoadingText pending={structurePending}>Gestão de Organizações</StaticLoadingText></h2>
        <p><StaticLoadingText pending={structurePending}>Arquivos e documentos por organização.</StaticLoadingText></p>
        <Table state={regions.organizations} structurePending={structurePending} contentPending={organizationPresentation.contentPending}
          headers={["Organização", "Slug", "Pasta", "Projetos", "Usuários", "Arquivos", "Status"]}
          rows={organizations.map((org) => [
            org.name,
            org.slug,
            org.dropboxRootPath || "/projects",
            String(org.projectCount || 0),
            String(org.userCount || 0),
            String(org.fileCount || 0),
            statusLabel(org.active),
          ])}
        />
      </section>
    );
  }

  function renderUsers() {
    return (
      <AdminUserManager
        key={usersAccessEpoch}
        users={users}
        organizations={organizations}
        loading={regions.users.pending}
        usersLoaded={regions.users.loaded}
        organizationsLoaded={regions.organizations.loaded}
        structurePending={structurePending}
        usersContentPending={userPresentation.contentPending}
        organizationsContentPending={organizationPresentation.contentPending}
        initialOrganizationId={params.get("organization")}
        currentUserId={user?.id}
        isSuperAdmin={isSuperAdmin}
        onRefresh={refreshAdminData}
        onMessage={handleMessage}
        onSessionInvalidated={() => window.location.assign("/login?passwordChanged=1")}
      />
    );
  }

  function renderProjects() {
    return <AdminProjects projects={projects} organizations={organizations} state={regions.projects} organizationsState={regions.organizations} user={user} structurePending={structurePending} contentPending={projectPresentation.contentPending}
      onRefresh={() => {
        // Never fall back to a pre-transition inventory when the new read fails.
        setProjects([]);
        setRegions(current => ({ ...current, projects: initialRegions().projects }));
        void refreshAdminData();
      }} />;
  }

  function renderRequests() {
    return <AdminRequests sessionAvailable={!error} />;
  }

  function renderAudit() {
    return <AdminAudit sessionAvailable={!error} />;
  }

  function renderSystem() {
    return <AdminSystem sessionAvailable={!error} />;
  }

  function renderActiveSection() {
    if (section === "roadmapPanel") return <GlobalPanel actor={String(user?.id)} />;
    if (section === "roadmapAccess") return <PanelAccess />;
    if (organizationsWorkspace) return <AdminOrganizationsSection />;
    if (section === "organizations") return renderOrganizations();
    if (section === "users") return renderUsers();
    if (section === "projects") return renderProjects();
    if (section === "requests") return renderRequests();
    if (section === "audit") return renderAudit();
    if (section === "system") return renderSystem();
    return renderOverview();
  }

  return (
    <main className={`maono-admin-page admin-page maono-admin-workspace${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}>
      <AdminSidebar
        user={user}
        profileLabel={roleLabel(user?.role)}
        section={section}
        items={navItems}
        collapsed={sidebarCollapsed}
        structurePending={structurePending}
        onToggle={() => setSidebarCollapsed(value => !value)}
        onSection={value => setSection(value as AdminSection)}
        onLogout={handleLogout}
      />

      <section className="admin-main admin-workspace-main">
        <nav className="admin-workspace-breadcrumb" aria-label="Caminho da página">
          <Link to="/projects"><StaticLoadingText pending={structurePending}>Início</StaticLoadingText></Link>
          <AdminIcon name="chevron-right" />
          {section === "overview" ? (
            <span aria-current="page"><StaticLoadingText pending={structurePending}>Painel Admin</StaticLoadingText></span>
          ) : (
            <>
              <Link to="/admin?section=overview"><StaticLoadingText pending={structurePending}>Painel Admin</StaticLoadingText></Link>
              <AdminIcon name="chevron-right" />
              <span aria-current="page"><StaticLoadingText pending={structurePending}>{sectionTitle(section)}</StaticLoadingText></span>
            </>
          )}
        </nav>
        <header className="mm-projects-topbar admin-topbar admin-workspace-header">
          <AdminIcon name={section === "overview" ? "shield" : navItems.find(item => item.section === section)?.icon || "shield"} className="admin-workspace-heading-icon" />
          <div className="admin-workspace-heading-copy">
            <h1><StaticLoadingText pending={structurePending}>{sectionTitle(section)}</StaticLoadingText></h1>
            <p><StaticLoadingText pending={structurePending}>{section === "overview" ? "Visão geral da plataforma" : "Administração da plataforma"}</StaticLoadingText></p>
          </div>
          {organizationsWorkspace ? <div id="admin-organizations-actions" /> : null}
          {section === "users" && params.get("org_return") === "organizations" ? <AdminQueryLink params={new URLSearchParams({ ...Object.fromEntries(params), section: "organizations" })}>Voltar às organizações</AdminQueryLink> : null}
        </header>

        <div className="admin-content admin-workspace-content">
          {error && <div className="admin-notice error">{error}</div>}
          {success && <div className="admin-notice success">{success}</div>}
          {Object.entries(regions).filter(([, state]) => state.error).map(([key, state]) => (
            <div className="admin-notice error" role="alert" key={key}>
              <strong>{regionLabels[key]}: </strong>{state.error}
              {state.retryable && <button type="button" className="mm-btn admin-workspace-retry" disabled={isRefreshing} onClick={() => { if (!isRefreshing) void refreshAdminData(); }}>Tentar novamente</button>}
            </div>
          ))}
          <LoadingStatus loading={isRefreshing || presentationPending} refreshing={(regions.projects.pending && regions.projects.loaded && !projectPresentation.contentPending) || (regions.organizations.pending && regions.organizations.loaded && !organizationPresentation.contentPending) || (regions.users.pending && regions.users.loaded && !userPresentation.contentPending)} label="Carregando dados administrativos." refreshingLabel="Atualizando dados administrativos." />
          <AdminQueryInventory organizations={regions.organizations.loaded && !regions.organizations.error ? organizations : []} pending={regions.organizations.pending}>
            {renderActiveSection()}
          </AdminQueryInventory>
        </div>
      </section>
    </main>
  );
}

function Table({ headers, rows, state, structurePending, contentPending }: { headers: string[]; rows: string[][]; state: AdminRegionState; structurePending: boolean; contentPending: boolean }) {
  const skeletonRows = useSkeletonCount({ layout: "table", itemHeight: 45, reservedHeight: 260, maxCount: 10 });
  return (
    <div className="mm-table-wrap" aria-busy={state.pending || contentPending}>
      <table>
        <thead>
          <tr>{headers.map((header) => <th key={header} scope="col"><StaticLoadingText pending={structurePending}>{header}</StaticLoadingText></th>)}</tr>
        </thead>
        <tbody>
          {contentPending ? Array.from({ length: skeletonRows }, (_, rowIndex) => (
            <tr key={`pending-${rowIndex}`} aria-hidden="true">{headers.map((header, columnIndex) => <td key={header}><Skeleton width={`${52 + ((rowIndex + columnIndex) % 4) * 11}%`} height={12} /></td>)}</tr>
          )) : !state.loaded ? (
            <tr><td colSpan={headers.length}>Dados indisponíveis.</td></tr>
          ) : rows.length === 0 ? (
            <tr><td colSpan={headers.length}>Nenhum registro encontrado.</td></tr>
          ) : (
            rows.map((row, rowIndex) => (
              <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={`${rowIndex}-${cellIndex}`}>{cell}</td>)}</tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export default AdminPage;
