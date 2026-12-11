// web/app/api/studio/aa-prices/route.ts
// AA-1189 D1 — the Content studio's "AA prices for your agency" page (lib/studio/aaPrices.ts): GET only. The studio
// role is checked here first (owner / editor / viewer, AA-1395: the API answers a viewer by the owner's "AA prices for
// every member" switch, {kind: "prices_off"} when it is off; any other role gets {kind: "no_access"} and the CRM API
// is not asked), then
// the CRM API GET /crm/v1/studio/aa-prices with the person's own partner access token and the verified studio token's
// tenant (never the request's; crmCall, lib/bff.ts SERVER_ONLY_ROUTES). The API checks the studio membership with CIS
// again, writes the audit event and reads Booking for that tenant only. Display states answer 200 + kind (not linked,
// no access); a failure keeps its status (503 / 429). No-store; nothing is logged.
import { NextRequest, NextResponse } from "next/server";
import { TARIFF_TIMEOUT_MS } from "@/lib/aaTariff";
import { crmCall } from "@/lib/crmApi";
import { jsonInit } from "@/lib/jsonResponse";
import { accessValid, readSession } from "@/lib/session";
import {
  STUDIO_AA_PRICES_CURRENCY,
  STUDIO_AA_PRICES_UPSTREAM,
  studioPricesAnswer,
  studioSeesPrices,
} from "@/lib/studio/aaPrices";
import { requireStudio, withRenewed } from "@/lib/studio/auth-server";
import { studioClaims } from "@/lib/studio/studioSession";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function answer(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, jsonInit({ status, headers: NO_STORE }));
}

export async function GET(req: NextRequest) {
  const auth = await requireStudio(req);
  if (!auth.ok) return auth.response;
  if (!studioSeesPrices(studioClaims(auth.token).csr)) return withRenewed(answer({ kind: "no_access" }), auth.renewed, auth.cfg);
  const session = readSession(auth.cfg, req.cookies);
  if (!session || !accessValid(session)) return withRenewed(answer({ detail: "session_expired" }, 401), auth.renewed, auth.cfg);
  const result = await crmCall<unknown>(auth.cfg, { ...session, tid: auth.tenantId }, "GET", STUDIO_AA_PRICES_UPSTREAM, {
    query: new URLSearchParams({ currency: STUDIO_AA_PRICES_CURRENCY }),
    timeoutMs: TARIFF_TIMEOUT_MS,
  });
  const out = studioPricesAnswer(result);
  return withRenewed(answer(out.body, out.status), auth.renewed, auth.cfg);
}
