// web/lib/studio/roleGate.ts
// AA-1240 — which Content studio role may change what, for the kit RoleGate of every studio writing page
// (app/(studio)/portal/_components/StudioRoleGate.tsx). The rule mirrors CIS api/middleware/tenant_role.py, the
// authority that refuses every write the role may not make (403 studio_role_forbidden):
//   - "content": tours, texts, brand, facts, plans, publishing: the owner and editors;
//   - "account": channel connections, the API key, members, webhooks, add-ons, account settings
//     (/v1/integrations, /v1/account, /v1/webhooks): the owner only;
//   - a viewer changes nothing; an unknown role string is a viewer (CIS fails closed the same way);
//   - a token with no role (csr) is the owner, as CIS treats it (no route mints one since AA-1036).
// Display only, never an access decision. No React here (unit-tested in tests/studio/roleGate.test.ts).

export type StudioGateScope = "content" | "account";

/** react-query's status of the /api/tenant/me answer the role comes from. */
export type StudioRoleStatus = "pending" | "error" | "success";

/** May this Content studio role change things in `scope`? null while the role is not known (still loading, or the
 *  /api/tenant/me read failed): the kit RoleGate then renders the content read-only with no note. */
export function studioGateAllowed(
  scope: StudioGateScope, role: string | null | undefined, status: StudioRoleStatus,
): boolean | null {
  if (status !== "success") return null;
  if (role == null || role === "owner") return true;
  if (role === "editor") return scope === "content";
  return false;
}
