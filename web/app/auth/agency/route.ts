// /auth/agency — pick the agency the session works in (AA-935). The id is checked against the caller's own
// memberships, so a session can only ever hold an agency the person belongs to; the API checks the membership again
// on every call (tenant_tx()).
//
//   POST (form tenant_id, next)  same-origin only; the shared agency chooser (AA-1261): open that agency for the CRM
//                                and the Content studio together (lib/openAgency.ts), on the page asked for or the
//                                person's work page there (lib/landing.ts), in the area they are in now when the
//                                agency has it (the remembered place: "Switch agency" from the studio stays in a studio)
//   GET  ?next=…                 the CRM's own pick when its session has no agency (lib/crmContext.ts): the one active
//                                CRM agency; AA-1261: with several, the one this person last worked in or the one the
//                                studio has open, else the chooser
//
// AA-1261: the list is the one the CRM and the studio share: the CRM memberships (GET /crm/v1/memberships) and the
// person's Content studios (CIS GET /auth/tenant-memberships). A studio-only agency opens the studio and leaves the
// CRM session's agency as it was.
//
// AA-940: the agency audit's "sign-ins" (design §4.9), sent server side as POST /crm/v1/audit/sign-in for the picked
// agency, best effort:
//   - GET records only when the session carries the one-shot `si` flag that /auth/callback sets after a real Cognito
//     sign-in. A GET has a side effect only then: it.com is a public suffix (AA-911), so a sibling host can make a
//     signed-in browser load /auth/agency with the Lax cookie, and must not be able to add sign-in events.
//   - POST (a person picking or switching agency in the chooser, behind refuseForeignWrite) always records.
// Either way the new session cookie drops the flag. The browser has no BFF route to the sign-in endpoint.
import type { NextRequest } from "next/server";
import { requestConfig, type WebConfig } from "@/lib/config";
import { fetchMemberships, recordSignIn } from "@/lib/crmApi";
import { safeNext } from "@/lib/hosts";
import { targetIn, type Area } from "@/lib/landing";
import { lastPlaceCookie, readLastPlace } from "@/lib/lastPlace";
import { loadAgencies, openAgency } from "@/lib/openAgency";
import { redirectTo, withCookies } from "@/lib/respond";
import { accessValid, readSession, sessionCookie, type Session } from "@/lib/session";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

function keep(session: Session, tid: string) {
  const { v: _v, exp: _exp, si: _si, ...rest } = session;
  return { ...rest, tid };
}

function chooser(next: string): string {
  return `/select-agency?next=${encodeURIComponent(next)}&manual=1`;
}

export async function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  const next = safeNext(request.nextUrl.searchParams.get("next"));
  const session = readSession(cfg, request.cookies);
  if (!cfg.authConfigured || !accessValid(session)) {
    return redirectTo(cfg, `/auth/refresh?next=${encodeURIComponent(`/select-agency?next=${encodeURIComponent(next)}`)}`);
  }
  const found = await fetchMemberships(cfg, session);
  const active = found.ok ? found.data.filter((m) => m.tenant_status === "active") : [];
  // AA-1261: one agency for both areas: the place this person last worked in, else the agency the studio has open.
  const last = readLastPlace(cfg, request.cookies, session);
  const preferred = [last?.tenantId, request.cookies.get("cis_tenant_id")?.value].filter(Boolean);
  const pick = active.length === 1 ? active[0] : preferred.map((id) => active.find((m) => m.tenant_id === id)).find(Boolean);
  if (pick) {
    const picked = keep(session, pick.tenant_id);
    if (session.si === 1) await recordSignIn(cfg, { ...session, tid: picked.tid });
    const cookies = [sessionCookie(cfg, picked), lastPlaceCookie(cfg, session, { tenantId: pick.tenant_id, area: "crm" })];
    return withCookies(redirectTo(cfg, next), cookies);
  }
  return redirectTo(cfg, chooser(next));
}

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  const { tenantId, next } = readPick(await request.formData());
  const session = readSession(cfg, request.cookies);
  if (!cfg.authConfigured || !accessValid(session)) return redirectTo(cfg, `/auth/refresh?next=${encodeURIComponent("/select-agency")}`, 303);
  // The area the person is in now (the remembered place): a switch from the studio stays in a studio, from the CRM
  // in the CRM, when the picked agency has it.
  const pick = await pickOf(cfg, session, tenantId, next, readLastPlace(cfg, request.cookies, session)?.area ?? null);
  if (!pick) return redirectTo(cfg, chooser(next ?? "/"), 303);
  const opened = await openAgency(cfg, request.cookies, session, pick.entry, pick.area, "always");
  return withCookies(redirectTo(cfg, pick.path, 303), opened.cookies);
}

/** The chooser form: the agency id and the page asked for ("" = the work page). */
function readPick(form: FormData): { tenantId: string; next: string | null } {
  const asked = String(form.get("next") ?? "");
  return { tenantId: String(form.get("tenant_id") ?? ""), next: asked ? safeNext(asked) : null };
}

/** The agency picked, if the person can open it, and where to go in it; null otherwise. */
async function pickOf(cfg: WebConfig, session: Session, tenantId: string, next: string | null, area: Area | null) {
  const view = await loadAgencies(cfg, session);
  const entry = view.agencies.find((a) => a.tenantId === tenantId);
  const target = entry ? targetIn(entry, next, area) : null;
  return entry && target ? { entry, ...target } : null;
}
