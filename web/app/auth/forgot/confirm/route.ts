// POST /auth/forgot/confirm { email, code, password, repeat } — AA-1276 slice 2 (root ADR 0006f amendment A2): step 2
// of the CRM web's own "Forgot password" page. Public and same-origin only (refuseForeignWrite, before the body is
// read). Two different fields, a password under the pool's minimum and one of the 3,000 most common passwords are
// refused before anything else; then the throttle (per visitor here, per address in the CRM API), then Cognito
// ConfirmForgotPassword (lib/passwordReset.ts). 200 { ok, outcome: "reset" }, else the refusal (code_wrong also for an address without an
// account, code_expired, try_later, ...). Sets no cookie and signs nobody in: the page then offers "Sign in" (password
// and authenticator app on managed login). One log line per decided attempt: the step and the outcome code only.
import type { NextRequest } from "next/server";
import { ownPasswordResetEnabled, requestConfig } from "@/lib/config";
import { confirmReset, logReset, parseConfirm } from "@/lib/passwordReset";
import { json } from "@/lib/respond";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  if (!ownPasswordResetEnabled(cfg)) return json({ detail: "not_enabled" }, 404);
  const parsed = parseConfirm(await request.json().catch(() => null));
  const result = "ok" in parsed ? parsed : await confirmReset(cfg, parsed, request.headers.get("cloudfront-viewer-address"));
  if (result.ok || result.detail !== "invalid_body") logReset("confirm", result);
  return result.ok ? json({ ok: true, outcome: result.outcome }) : json({ detail: result.detail }, result.status);
}
