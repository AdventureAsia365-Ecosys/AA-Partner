"use client";
// web/app/(studio)/portal/_components/StudioRoleGate.tsx
// AA-1240 (S300 UI audit P2-07) — the Content studio's role on its writing pages: the kit RoleGate fed by the
// person's studio role (useStudioRoleState, /api/tenant/me) and the scope rule of lib/studio/roleGate.ts. A viewer
// reads every page under one lock note ("Only an owner or editor can change this. You can read it.") and sees no write
// button: each write control sits in the kit <WriteOnly>, which the locked gate hides. Until the role is known the
// controls stay hidden and no note shows (no button flashes, then vanishes).
//
//   <StudioRoleGate>…a list with filters and write buttons…</StudioRoleGate>          scope "content", fields live
//   <StudioRoleGate scope="account" fields="disabled">…a settings form…</StudioRoleGate>
//
// Nested gates say it once: inside a gate that already shows its note (a page-level gate around several sections),
// an inner locked gate is silent (still read-only). An inner gate with a narrower scope still speaks when the outer
// one is open: an editor on the Publish page reads "Only the account owner can change this." on the channel form.
//
// Display only: CIS refuses every write the role may not make (api/middleware/tenant_role.py).
import { createContext, useContext, type ReactNode } from "react";
import { RoleGate, RoleLockNote, useT, type RoleGateNeed } from "@/app/_kit";
import { useStudioRoleState } from "@/app/_kit/local/studio/useShellData";
import { studioGateAllowed, type StudioGateScope } from "@/lib/studio/roleGate";
import { STUDIO_ROLE_MESSAGES } from "./studioRole.messages";

/** True inside a gate that shows its lock note: inner gates stay silent. */
const NoteShown = createContext(false);

/** The gate state of `scope` for the signed-in person (null while the role is not known) and the role's words. */
export function useStudioGate(scope: StudioGateScope = "content"): { allowed: boolean | null; role: string } {
  const { role, status } = useStudioRoleState();
  const t = useT(STUDIO_ROLE_MESSAGES);
  return { allowed: studioGateAllowed(scope, role, status), role: t(scope) };
}

export function StudioRoleGate({ scope = "content", fields = "live", testId, children }: {
  scope?: StudioGateScope;
  /** "live" (default): fields and filters stay usable, only the WriteOnly controls hide; "disabled": a form. */
  fields?: "live" | "disabled";
  testId?: string;
  children?: ReactNode;
}) {
  const { allowed, role } = useStudioGate(scope);
  const outerNote = useContext(NoteShown);
  // An outer gate already said it: stay read-only (null = locked, no note) instead of a second note.
  const shown = outerNote && allowed === false ? null : allowed;
  return (
    <NoteShown.Provider value={outerNote || allowed === false}>
      <RoleGate allowed={shown} role={role} fields={fields} testId={testId ?? `studio-role-gate-${scope}`}>
        {children}
      </RoleGate>
    </NoteShown.Provider>
  );
}

/** The lock note alone, for a part that draws its own read-only view (need "change") or whose content the role may
 *  not read at all (need "see"). Nothing while the role is not known. */
export function StudioLockNote({ scope = "content", need = "change", testId }: {
  scope?: StudioGateScope;
  need?: RoleGateNeed;
  testId?: string;
}) {
  const { role } = useStudioGate(scope);
  return <RoleLockNote need={need} role={role} testId={testId ?? `studio-lock-note-${scope}`} />;
}
