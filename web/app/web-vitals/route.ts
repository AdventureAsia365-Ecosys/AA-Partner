// app/web-vitals/route.ts — AA-1201 (S304): the partner web's Web Vitals server route (partner, client and academy
// hosts; proxy.ts lets WEB_VITALS_PATH through on every host like /healthz). The kit reporter
// (app/_kit/core/WebVitalsReporter.tsx, mounted in app/layout.tsx) sends one report per route when a page is hidden;
// this route checks the request comes from the site it was sent to (lib/writeGuard.ts refuseForeignWrite against the
// public origin of the request's host: the partner and academy hosts through requestConfig, a client host as itself),
// adds the app id "crm", that origin and the commit it runs (the browser never picks them; kit forwardBody) and
// forwards it to the CIS ingest POST /content/web-vitals/v1/samples (CIS_API_URL), which checks origin, size, shape and
// rate and samples the page view. It answers 204 whatever happens, a refused request included: a report is best effort
// and must never be a failed request on a page (the UI smokes record them). With no CIS_API_URL it forwards nothing.
// No session, no cookie read, no secret: the ingest is public.
import { NextRequest } from "next/server";
import { FORWARD_MAX_BYTES, WEB_VITALS_APP_HEADER, WEB_VITALS_INGEST_PATH, forwardBody } from "@/app/_kit/core/webVitals";
import { requestConfig, type WebConfig } from "@/lib/config";
import { hostOnly } from "@/lib/hosts";
import { expectedOrigin, refuseForeignWrite } from "@/lib/writeGuard";

const FORWARD_TIMEOUT_MS = 3000; // a report is best effort: never hold a server worker longer

export const dynamic = "force-dynamic";

function done(): Response {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

/** The configuration whose public origin is the site of this request: a client host answers as itself. */
function siteConfig(req: NextRequest): WebConfig {
  const cfg = requestConfig(req);
  const host = hostOnly(req.headers.get("host"));
  return cfg.clientHosts.includes(host) && cfg.publicOrigin.startsWith("https://")
    ? { ...cfg, publicOrigin: `https://${host}` } : cfg;
}

export async function POST(req: NextRequest): Promise<Response> {
  const cfg = siteConfig(req);
  if (refuseForeignWrite(cfg, req)) return done();
  if (!cfg.cisApiUrl || Number(req.headers.get("content-length") ?? "0") > FORWARD_MAX_BYTES) return done();
  const body = forwardBody(await req.text(), { app: "crm", origin: expectedOrigin(cfg, req), buildSha: cfg.gitSha });
  if (body === null) return done();
  try {
    const res = await fetch(`${cfg.cisApiUrl}${WEB_VITALS_INGEST_PATH}`, {
      method: "POST", body, cache: "no-store", signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      headers: { "Content-Type": "application/json", [WEB_VITALS_APP_HEADER]: "crm" },
    });
    if (res.status >= 500) console.warn(`web-vitals: CIS ingest answered ${res.status}`);
  } catch (e) {
    console.warn(`web-vitals: CIS ingest unreachable (${e instanceof Error ? e.name : "error"})`);
  }
  return done();
}
