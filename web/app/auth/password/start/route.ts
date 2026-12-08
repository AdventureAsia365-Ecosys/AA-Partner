// GET /auth/password/start — "Confirm it's you" on Settings > Your password (AA-1276, root ADR 0006f): start the
// step-up sign-in (code + PKCE, prompt=login, the self-service scope). Needs a live everyday session; the sealed
// attempt carries `p: "password"` and its start time `t`, and its state the step-up prefix, so /auth/callback finishes
// it as a step-up and sends any refusal back to the password page (lib/passwordStepUp.ts). Like
// /auth/sign-in, the only effect of this GET is the attempt cookie and the redirect to managed login.
import type { NextRequest } from "next/server";
import { requestConfig } from "@/lib/config";
import { langOf, LOCALE_COOKIE, resolveLocale } from "@/lib/i18n";
import { authorizeUrl, randomToken } from "@/lib/oauth";
import { PASSWORD_PAGE, stepUpState } from "@/lib/passwordStepUp";
import { redirectExternal, redirectTo, withCookies } from "@/lib/respond";
import { nowSeconds } from "@/lib/seal";
import { accessValid, readSession, txCookie } from "@/lib/session";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return redirectTo(cfg, "/signed-out?reason=unavailable", 307, request.nextUrl.origin);
  if (!accessValid(readSession(cfg, request.cookies))) {
    return redirectTo(cfg, `/auth/refresh?next=${encodeURIComponent(PASSWORD_PAGE)}`);
  }
  const locale = resolveLocale({ cookie: request.cookies.get(LOCALE_COOKIE)?.value });
  // `t` = when the attempt started: the callback refuses a sign-in older than it (prompt=login is only a request).
  const tx = {
    state: stepUpState(randomToken()),
    verifier: randomToken(48),
    nonce: randomToken(),
    next: PASSWORD_PAGE,
    p: "password" as const,
    t: nowSeconds(),
  };
  const res = redirectExternal(authorizeUrl(cfg, { ...tx, lang: langOf(locale), stepUp: true }));
  return withCookies(res, [txCookie(cfg, tx)]);
}
