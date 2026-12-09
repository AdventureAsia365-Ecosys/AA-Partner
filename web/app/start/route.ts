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
import { decideLanding, START_PATH } from "@/lib/landing";
import { readLastPlace } from "@/lib/lastPlace";
import { loadAgencies, openAgency } from "@/lib/openAgency";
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
  if (!view.crm.ok && view.crm.status === 401) {
    // The API refused a token this web accepts: renew once, then show the chooser's error state instead of looping.
    if (request.nextUrl.searchParams.get(REFRESH_MARKER) !== "1") return redirectTo(cfg, `/auth/refresh?next=${encodeURIComponent(withRefreshMarker(self))}`);
  }
  if (!view.crm.ok && view.agencies.length === 0) return redirectTo(cfg, chooser(next));
  const landing = decideLanding({
    agencies: view.agencies,
    last: readLastPlace(cfg, request.cookies, session),
    next,
    studioUnknown: view.studioUnknown,
  });
  if (landing.kind === "choose") return redirectTo(cfg, chooser(next));
  if (landing.kind === "none") {
    // CIS could not answer and the CRM lists nothing: the studio's "unavailable" page (fail closed); else no agency.
    return redirectTo(cfg, landing.studioUnknown ? "/portal-access/none?reason=unavailable" : "/select-agency?manual=1");
  }
  const opened = await openAgency(cfg, request.cookies, session, landing.entry, landing.area, "first");
  return withCookies(redirectTo(cfg, landing.path), opened.cookies);
}

/** The shared chooser, with the page the person asked for (if any). */
function chooser(next: string | null): string {
  return `/select-agency?manual=1${next ? `&next=${encodeURIComponent(next)}` : ""}`;
}
