export { runProtected } from "../rf20-operator.mjs";

// No project, account or organization defaults. A protected, single-use grant
// binds the exact synthetic inventory to the approved SHA and deployment.
export const manifest = Object.freeze({
  id: "rf20-project-metadata-time",
  version: 1,
  description: "TZ-09 • Horários de criação e alteração de projeto após recarga em produção.",
  mutationMode: "controlled_mutation",
  mutationBudgetMs: 600_000,
  requiresBrowser: true,
  requiresApprovedIdentities: true,
  requiredProfiles: Object.freeze(["editor"]),
  requiredRoles: Object.freeze({ editor: "editor" }),
  requiredPermissions: Object.freeze({ editor: Object.freeze(["project.view", "project.edit"]) }),
  managedFlags: Object.freeze({}),
  prerequisites: Object.freeze([
    "Protected dispatcher with exclusive RF-20 grant, fixed production origin and private durable evidence volume",
    "Authorized synthetic organization, project, version, content digests, recovery reference and dedicated editor",
    "Successful preflight, separate window approval and scoped D1 reader before a single UI edit",
  ]),
  cleanup: Object.freeze({
    policy: "rf20-description-cas-v1",
    method: "Restore only the owned V+1 marker via metadata PATCH and verify the original content at V+2.",
    interruption: "Do not replay writes. Independently reconcile the private receipt before a new window.",
  }),
  cases: Object.freeze(["TZ-09"]),
});
