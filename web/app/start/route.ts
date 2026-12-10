// GET /start[?next=/path] — AA-1261 (S309 decision D1, option A): the one entry of the agency app. The bare host "/"
// answers 307 here (proxy.ts), so every sign-in ends here unless the person asked for a page. The landing rule is
// lib/landing.ts; this handler reads both membership lists (lib/openAgency.ts) and either opens the agency (CRM and
// studio together) on the person's work page, or shows the shared chooser once, or the "no agency" state.
//
// A GET that sets the session's agency, as GET /auth/agency always did: the AA-940 sign-in event is sent only when the
// session carries the one-shot `si` flag of a real Cognito sign-in, so a sibling host that makes the browser load this
// URL adds no sign-in events (AA-911: it.com is a public suffix).
import type { NextRequest } from "next/server";
import { requestConfig } from "@/lib/config";
import { REFRESH_MARKER, safeNext, withRefreshMarker } from "@/lib/hosts";
import { decideLanding, START_PATH, type Landing } from "@/lib/landing";
import { readLastPlace } from "@/lib/lastPlace";
import { loadAgencies, openAgency } from "@/lib/openAgency";
import { isRevoked, refreshPath } from "@/lib/reauth";
import { redirectTo, withCookies } from "@/lib/respond";
import { accessValid, readSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return redirectTo(cfg, "/signed-out?reason=unavailable", 307, request.nextUrl.origin);
  const asked = request.nextUrl.searchParams.get("next");
  const next = asked ? safeNext(asked) : null;
  const self = `${START_PATH}${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  const session = readSession(cfg, request.cookies);
  if (!accessValid(session)) return redirectTo(cfg, `/auth/refresh?next=${encodeURIComponent(self)}`);
  const view = await loadAgencies(cfg, session);
  // AA-1399: the person's sessions were ended (authenticator reset): /auth/refresh?revoked=1 ends this one and starts a
  // full sign-in (lib/reauth.ts), even when the Content studio still lists agencies.
  if (isRevoked(view.crm)) return redirectTo(cfg, refreshPath(self, "session_revoked"));
  // The API refused a token this web accepts: renew once, then show the chooser's error state instead of looping.
  if (refusedOnce(view.crm, request)) return redirectTo(cfg, `/auth/refresh?next=${encodeURIComponent(withRefreshMarker(self))}`);
  if (!view.crm.ok && view.agencies.length === 0) return redirectTo(cfg, chooser(next));
  const landing = decideLanding({
    agencies: view.agencies,
    last: readLastPlace(cfg, request.cookies, session),
    next,
    studioUnknown: view.studioUnknown,
  });
  if (landing.kind !== "open") return redirectTo(cfg, elsewhere(landing, next));
  const opened = await openAgency(cfg, request.cookies, session, landing.entry, landing.area, "first");
  return withCookies(redirectTo(cfg, landing.path), opened.cookies);
}

/** The CRM API answered 401 and this request is not already the one back from a refresh. */
function refusedOnce(crm: { ok: boolean; status?: number }, request: NextRequest): boolean {
  return !crm.ok && crm.status === 401 && request.nextUrl.searchParams.get(REFRESH_MARKER) !== "1";
}

/** No agency to open directly: the chooser, the no-agency state, or (CIS could not answer and the CRM lists nothing)
 *  the studio's "unavailable" page (fail closed). */
function elsewhere(landing: Exclude<Landing, { kind: "open" }>, next: string | null): string {
  if (landing.kind === "choose") return chooser(next);
  return landing.studioUnknown ? "/portal-access/none?reason=unavailable" : "/select-agency?manual=1";
}

/** The shared chooser, with the page the person asked for (if any). */
function chooser(next: string | null): string {
  return `/select-agency?manual=1${next ? `&next=${encodeURIComponent(next)}` : ""}`;
}
