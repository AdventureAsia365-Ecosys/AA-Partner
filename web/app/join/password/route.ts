// POST /join/password { password, repeat } — AA-1276 (root ADR 0006f amendment A1, tech lead decision D10 = a): an
// invited member chooses their first password on the join page. Public (the person has no session yet) and
// same-origin only (refuseForeignWrite, before any cookie or body is read). Needs this browser's invitation and its
// claim answer with the one-time password (sealed cookies on /join, lib/invite.ts).
//
// The web refuses two different fields, a short password and one of the 3,000 most common passwords WITHOUT calling
// Cognito (422 password_common), then saves it through the public Cognito API with the one-time password
// (lib/firstPassword.ts: InitiateAuth + NEW_PASSWORD_REQUIRED; Cognito then asks for the authenticator, a session the
// web drops: no token is issued or kept). On success the claim cookie is resealed without the one-time password and
// marked "password set", and the page offers "Continue to sign in". A second submit (the cookie already says "set", or
// the chosen password already works) answers 200 too, so the person goes on to sign in.
// One log line per decided attempt: the outcome code only, never a password or an address.
import type { NextRequest, NextResponse } from "next/server";
import { firstPasswordEnabled, requestConfig, type WebConfig } from "@/lib/config";
import {
  firstPasswordOutcome, localFirstRefusal, parseFirstPassword, setFirstPassword, type FirstPasswordResult,
} from "@/lib/firstPassword";
import { inviteCookieNames, openClaim, openInvite, passwordSetCookie, type ClaimResult } from "@/lib/invite";
import { json, withCookies } from "@/lib/respond";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

function logged(result: FirstPasswordResult): FirstPasswordResult {
  console.info(JSON.stringify({ event: "crm_web_first_password", outcome: firstPasswordOutcome(result) }));
  return result;
}

/** This browser's invitation and its claim answer with a one-time password, or the answer that ends the request. */
function invitation(cfg: WebConfig, request: NextRequest): { token: string; claim: ClaimResult; temporary: string } | NextResponse {
  const names = inviteCookieNames(cfg);
  const token = openInvite(cfg, request.cookies.get(names.token)?.value);
  const claim = openClaim(cfg, request.cookies.get(names.claim)?.value, token);
  if (!token || !claim) return json({ detail: "no_invitation" }, 409);
  if (claim.passwordSet) return json({ ok: true, outcome: "already_set" });
  // An existing account (or an answer without a one-time password) signs in with its own password.
  if (!claim.temporaryPassword) return json({ detail: "no_temporary_password" }, 409);
  return { token, claim, temporary: claim.temporaryPassword };
}

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  // Setting off (or no Cognito Region): the page shows the one-time password, as before; this route is closed.
  if (!firstPasswordEnabled(cfg)) return json({ detail: "not_enabled" }, 404);
  const found = invitation(cfg, request);
  if (found instanceof Response) return found;
  const { token, claim, temporary } = found;
  const body = parseFirstPassword(await request.json().catch(() => null));
  if (!body) return json({ detail: "invalid_body" }, 400);
  const result = logged(localFirstRefusal(body) ?? (await setFirstPassword(cfg, claim.email, temporary, body.password)));
  if (!result.ok) return json({ detail: result.detail }, result.status);
  return withCookies(json({ ok: true, outcome: result.outcome }), [passwordSetCookie(cfg, claim, token)]);
}
