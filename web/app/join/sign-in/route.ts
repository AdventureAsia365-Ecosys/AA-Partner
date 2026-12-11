// GET /join/sign-in — AA-1276 (root ADR 0006f amendment A1): "Continue to sign in" after the invited person chose
// their first password on the join page (POST /join/password). Public. Starts managed login (code + PKCE, like
// /auth/sign-in) with the invited address prefilled (`login_hint`, read from the sealed claim answer on /join, a
// cookie /auth/sign-in never receives) and comes back to /join/accept. The address never travels in a URL of this
// site. Without a "password set" answer of this browser's invitation it is a plain sign-in to /join/accept.
import type { NextRequest } from "next/server";
import { requestConfig } from "@/lib/config";
import { langOf, LOCALE_COOKIE, resolveLocale } from "@/lib/i18n";
import { inviteCookieNames, openClaim, openInvite } from "@/lib/invite";
import { authorizeUrl, randomToken } from "@/lib/oauth";
import { redirectExternal, redirectTo, withCookies } from "@/lib/respond";
import { txCookie } from "@/lib/session";

export const dynamic = "force-dynamic";

const NEXT = "/join/accept";

export function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return redirectTo(cfg, "/signed-out?reason=unavailable", 307, request.nextUrl.origin);
  const names = inviteCookieNames(cfg);
  const token = openInvite(cfg, request.cookies.get(names.token)?.value);
  const claim = openClaim(cfg, request.cookies.get(names.claim)?.value, token);
  const locale = resolveLocale({ cookie: request.cookies.get(LOCALE_COOKIE)?.value });
  const tx = { state: randomToken(), verifier: randomToken(48), nonce: randomToken(), next: NEXT };
  const invitee = claim?.passwordSet ? claim.email : undefined;
  return withCookies(redirectExternal(authorizeUrl(cfg, { ...tx, lang: langOf(locale), invitee })), [txCookie(cfg, tx)]);
}
