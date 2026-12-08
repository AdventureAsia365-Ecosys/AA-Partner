// POST /auth/password/end — "Done" on Settings > Your password (AA-1276): revoke the step-up refresh token in Cognito
// (which ends its access token too) and clear the step-up cookie. Same-origin only; works after the access token
// expired as long as the sealed cookie can still be opened.
import type { NextRequest } from "next/server";
import { requestConfig } from "@/lib/config";
import { revoke } from "@/lib/oauth";
import { clearedStepUp, openStepUp } from "@/lib/passwordStepUp";
import { json, withCookies } from "@/lib/respond";
import { refuseForeignWrite } from "@/lib/writeGuard";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const cfg = requestConfig(request);
  const refused = refuseForeignWrite(cfg, request);
  if (refused) return refused;
  if (!cfg.authConfigured) return json({ detail: "unavailable" }, 503);
  const stepUp = openStepUp(cfg, request.cookies);
  if (stepUp?.rt) await revoke(cfg, stepUp.rt);
  return withCookies(json({ ok: true, hadStepUp: !!stepUp }), [clearedStepUp(cfg)]);
}
