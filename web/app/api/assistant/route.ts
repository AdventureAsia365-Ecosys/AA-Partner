// web/app/api/assistant/route.ts
// AA-704 (root ADR 0026) — the agency assistant's one route for the browser.
//   GET  ?area=crm|studio          -> {show: false} or {show, agency, ai_enabled, max_question_chars, turns_left_today}.
//        Fail closed: no agency, not a CRM member, a switched-off assistant or any error is {show: false}. On a studio
//        page the studio must be the one of the session's agency too.
//   POST {question, lang, page, agency} -> the closed turn (lib/assistant/run.ts): plan, look-ups and answer run here,
//        with the member's own session, so the browser never posts a look-up result. A refusal keeps the API's status,
//        code and Retry-After. `agency` is the one the panel was opened for: another one in the session is 409.
// Never logged: the question, the answer, a look-up. The routes of the API are server-only (lib/bff.ts).
import type { NextRequest, NextResponse } from "next/server";
import { ASK_BODY_BYTES, parseAsk } from "@/lib/assistant/ask";
import { readAssistantConfig } from "@/lib/assistant/config";
import { runTurn } from "@/lib/assistant/run";
import { requestConfig, type WebConfig } from "@/lib/config";
import { classifyHost } from "@/lib/hosts";
import { isRevoked, revokedCookies, SESSION_REVOKED } from "@/lib/reauth";
import { json, withCookies } from "@/lib/respond";
import { accessValid, readSession, type Session } from "@/lib/session";
import { requireStudio, withRenewed } from "@/lib/studio/auth-server";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

const onPartnerHost = (req: NextRequest) => classifyHost(req.headers.get("host"), requestConfig(req)) === "partner";

function liveSession(cfg: WebConfig, req: NextRequest): Session | null {
  const session = cfg.authConfigured ? readSession(cfg, req.cookies) : null;
  return accessValid(session) ? session : null;
}

/** AA-1399, as in the BFF: every session of the person was ended, so the cookies go and the next sign-in is a full one. */
function revoked(cfg: WebConfig, session: Session): NextResponse {
  console.info(JSON.stringify({ event: "crm_web_session_revoked", where: "assistant" }));
  return withCookies(json({ detail: SESSION_REVOKED }, 401), revokedCookies(cfg, session.em));
}

export async function GET(req: NextRequest) {
  if (!onPartnerHost(req)) return json({ detail: "not_found" }, 404);
  const cfg = requestConfig(req);
  const session = liveSession(cfg, req);
  if (!session) return json({ detail: "session_expired" }, 401);
  const area = req.nextUrl.searchParams.get("area");
  if (!session.tid || (area !== "crm" && area !== "studio")) return json({ show: false });

  const config = await readAssistantConfig(cfg, session);
  if (isRevoked(config)) return revoked(cfg, session);
  if (!config.ok || !config.data.enabled) return json({ show: false });
  const shown = {
    show: true,
    agency: session.tid,
    ai_enabled: config.data.aiEnabled,
    max_question_chars: config.data.maxQuestionChars,
    turns_left_today: config.data.turnsLeftToday,
  };
  if (area === "crm") return json(shown);
  const studio = await requireStudio(req);
  if (!studio.ok) return json({ show: false });
  return withRenewed(json(studio.tenantId === session.tid ? shown : { show: false }), studio.renewed, studio.cfg);
}

export async function POST(req: NextRequest) {
  const refused = refuseForeignWrite(requestConfig(req), req);
  if (refused) return refused;
  if (!onPartnerHost(req)) return json({ detail: "not_found" }, 404);
  const cfg = requestConfig(req);
  const session = liveSession(cfg, req);
  if (!session) return json({ detail: "session_expired" }, 401);

  const text = await req.text();
  if (Buffer.byteLength(text) > ASK_BODY_BYTES) return json({ detail: "body_too_large" }, 413);
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: refused below like any other body that is not a question
  }
  const ask = parseAsk(body);
  if (!ask) return json({ detail: "invalid_question" }, 422);
  if (!session.tid || (body as { agency?: unknown }).agency !== session.tid) return json({ detail: "agency_changed" }, 409);

  const result = await runTurn(ask, { cfg, session });
  if (result.ok) return json(result.turn);
  if (isRevoked(result)) return revoked(cfg, session);
  const res = json({ detail: result.detail }, result.status);
  if (result.retryAfter !== undefined) res.headers.set("Retry-After", String(result.retryAfter));
  return res;
}
