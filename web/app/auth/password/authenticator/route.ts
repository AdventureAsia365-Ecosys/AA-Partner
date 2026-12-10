// POST /auth/password/authenticator — Settings > Your password, "Replace my authenticator app" (AA-1397, root ADR
// 0006b amendment A2). Same origin only; needs the everyday session with an agency picked (409 agency_needed: the audit
// row needs the agency) AND a live step-up of the same person (lib/passwordStepUp.ts). Two steps (lib/authenticatorReset.ts):
//   { "action": "start" }                  -> { secret, uri }: a new authenticator secret (nothing changes yet);
//   { "action": "verify", "code": "123456" } -> { ok: true }: Cognito replaces the old authenticator with the new one,
//                                              then the step-up ends (refresh token revoked, cookies cleared).
// One log line per step and one agency audit row per verify attempt: the outcome code only, never a code or secret.
import type { NextRequest } from "next/server";
import { requestConfig, type WebConfig } from "@/lib/config";
import { recordAuthenticatorReset } from "@/lib/crmApi";
import { otpauthUri, parseCode, resetAuditOutcome, startReplacement, verifyReplacement } from "@/lib/authenticatorReset";
import { revoke } from "@/lib/oauth";
import { clearedStepUp, readStepUp, type StepUp } from "@/lib/passwordStepUp";
import { json, withCookies } from "@/lib/respond";
import { accessValid, readSession, type Session } from "@/lib/session";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

const LOG_EVENT = "crm_web_authenticator_replace";

async function start(session: Session, stepUp: StepUp) {
  const result = await startReplacement(stepUp.iss, stepUp.at);
  console.info(JSON.stringify({ event: LOG_EVENT, step: "start", outcome: result.ok ? "started" : result.detail }));
  if (!result.ok) return json({ detail: result.detail }, result.status);
  return json({ secret: result.secret, uri: otpauthUri(result.secret, session.em) });
}

async function verify(cfg: WebConfig, session: Session, stepUp: StepUp, code: string) {
  const result = await verifyReplacement(stepUp.iss, stepUp.at, code);
  const outcome = resetAuditOutcome(result);
  console.info(JSON.stringify({ event: LOG_EVENT, step: "verify", outcome }));
  await recordAuthenticatorReset(cfg, session, outcome);
  if (!result.ok) return json({ detail: result.detail }, result.status);
  // The replacement is done: the step-up is spent.
  if (stepUp.rt) await revoke(cfg, stepUp.rt);
  return withCookies(json({ ok: true }), clearedStepUp(cfg));
}

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  if (!cfg.authConfigured) return json({ detail: "unavailable" }, 503);
  const session = readSession(cfg, request.cookies);
  if (!accessValid(session)) return json({ detail: "sign_in_again" }, 401);
  if (!session.tid) return json({ detail: "agency_needed" }, 409);
  const stepUp = readStepUp(cfg, request.cookies, session.sub);
  if (!stepUp) return json({ detail: "confirm_again" }, 401);
  const body = ((await request.json().catch(() => null)) ?? {}) as { action?: unknown; code?: unknown };
  if (body.action === "start") return start(session, stepUp);
  const code = body.action === "verify" ? parseCode(body.code) : null;
  if (!code) return json({ detail: "invalid_body" }, 400);
  return verify(cfg, session, stepUp, code);
}
