// web/app/api/assistant/route.ts
// AA-704 (root ADR 0026) — the agency assistant's one route for the browser.
//   GET  ?area=crm|studio          -> {show: false} or {show, agency, ai_enabled, max_question_chars, turns_left_today,
//        retention_days}.
//        Fail closed: no agency, not a CRM member, a switched-off assistant or any error is {show: false}. On a studio
//        page the studio must be the one of the session's agency too.
//   POST {question, lang, page, agency} -> the closed turn (lib/assistant/run.ts): plan, look-ups and answer run here,
//        with the member's own session, so the browser never posts a look-up result. A refusal keeps the API's status,
//        code and Retry-After. `agency` is the one the panel was opened for: another one in the session is 409.
// Never logged: the question, the answer, a look-up. The routes of the API are server-only (lib/bff.ts).
import type { NextRequest, NextResponse } from "next/server";
import { ASK_BODY_BYTES, parseAsk } from "@/lib/assistant/ask";
import { readAssistantConfig } from "@/lib/assistant/config";
import { runTurn, type TurnResult } from "@/lib/assistant/run";
import { readCapped } from "@/lib/bffBody";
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

/** The signed-in person on the agency host, or the refusal. */
function admit(cfg: WebConfig, req: NextRequest): { session: Session } | { refusal: NextResponse } {
  if (!onPartnerHost(req)) return { refusal: json({ detail: "not_found" }, 404) };
  const session = liveSession(cfg, req);
  return session ? { session } : { refusal: json({ detail: "session_expired" }, 401) };
}

export async function GET(req: NextRequest) {
  const cfg = requestConfig(req);
  const admitted = admit(cfg, req);
  if ("refusal" in admitted) return admitted.refusal;
  const { session } = admitted;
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
    retention_days: config.data.retentionDays,
  };
  return area === "crm" ? json(shown) : onStudioPage(req, session.tid, shown);
}

/** On a studio page the open studio must be the session's agency: the answers are about that one. */
async function onStudioPage(req: NextRequest, agency: string, shown: object): Promise<NextResponse> {
  const studio = await requireStudio(req);
  if (!studio.ok) return json({ show: false });
  return withRenewed(json(studio.tenantId === agency ? shown : { show: false }), studio.renewed, studio.cfg);
}

/** The body as JSON; null when it is not (refused then like any other body that is not a question). */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function answered(cfg: WebConfig, session: Session, result: TurnResult): NextResponse {
  if (result.ok) return json(result.turn);
  if (isRevoked(result)) return revoked(cfg, session);
  const res = json({ detail: result.detail }, result.status);
  if (result.retryAfter !== undefined) res.headers.set("Retry-After", String(result.retryAfter));
  return res;
}

export async function POST(req: NextRequest) {
  const refused = refuseForeignWrite(requestConfig(req), req);
  if (refused) return refused;
  const cfg = requestConfig(req);
  const admitted = admit(cfg, req);
  if ("refusal" in admitted) return admitted.refusal;
  const { session } = admitted;

  const read = await readCapped(req.body, ASK_BODY_BYTES);
  if (read === "too_large") return json({ detail: "body_too_large" }, 413);
  const body = read === "aborted" ? null : parsed(await read.text());
  const ask = parseAsk(body);
  if (!ask) return json({ detail: "invalid_question" }, 422);
  if (!session.tid || (body as { agency?: unknown }).agency !== session.tid) return json({ detail: "agency_changed" }, 409);
  return answered(cfg, session, await runTurn(ask, { cfg, session }));
}
