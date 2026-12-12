// POST /auth/forgot/code { email } — AA-1276 slice 2 (root ADR 0006f amendment A2): step 1 of the CRM web's own
// "Forgot password" page. Public (the person cannot sign in) and same-origin only (refuseForeignWrite, before the body
// is read). The throttle (per visitor here, keyed on the browser's CloudFront-Viewer-Address; per address in the
// CRM API), then Cognito ForgotPassword (lib/passwordReset.ts). 200 { ok, outcome: "sent" }
// whether or not the address has an account (no account enumeration); 422 email_invalid, 429 try_later (the throttle
// or Cognito's request quota), 502 unavailable. One log line per decided attempt: the step and the outcome code only.
import type { NextRequest } from "next/server";
import { ownPasswordResetEnabled, requestConfig } from "@/lib/config";
import { logReset, parseCodeRequest, requestResetCode } from "@/lib/passwordReset";
import { json } from "@/lib/respond";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  // Setting off (or no Cognito Region): "Forgot your password?" opens managed login's page; this route is closed.
  if (!ownPasswordResetEnabled(cfg)) return json({ detail: "not_enabled" }, 404);
  const parsed = parseCodeRequest(await request.json().catch(() => null));
  if ("ok" in parsed) return json({ detail: parsed.detail }, parsed.status);
  const { result, cognito } = await requestResetCode(cfg, parsed.email, request.headers.get("cloudfront-viewer-address"));
  logReset("code", result, cognito);
  return result.ok ? json({ ok: true, outcome: result.outcome }) : json({ detail: result.detail }, result.status);
}
