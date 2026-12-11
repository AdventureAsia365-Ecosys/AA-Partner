// GET /auth/sign-in?next=/path — start the Cognito managed-login flow (code + PKCE). AA-935.
// AA-1386 (iOS installed-app spike): a sign-in whose `next` carries the installed app's launch marker gets an "a."
// state prefix and one PII-free log line, so the callback can tell app sign-ins apart (lib/agencyApp.ts).
// AA-1397: `?forgot=1` opens managed login's "Forgot your password?" page instead (the partner pool sends a code to
// the verified e-mail address); after the reset the person signs in and comes back here like any sign-in. One
// PII-free log line: the web never sees the reset itself (Cognito does it).
// AA-1276 slice 2 (root ADR 0006f amendment A2): with WEB_OWN_PASSWORD_RESET on (the default) `?forgot=1` goes to the
// CRM's own reset page (/auth/forgot, same `next`) instead, so every older link lands there too.
// AA-1399: a browser whose session was ended (an authenticator reset: the sealed "reauth" marker of lib/reauth.ts)
// signs in fully: `prompt=login` (password and the new authenticator even with a live managed-login session) and the
// person's own e-mail prefilled (`login_hint`). The callback drops the marker. A first sign-in is unchanged.
import type { NextRequest } from "next/server";
import { isAppLaunch, launchState } from "@/lib/agencyApp";
import { ownPasswordResetEnabled, requestConfig } from "@/lib/config";
import { safeNext } from "@/lib/hosts";
import { langOf, LOCALE_COOKIE, resolveLocale } from "@/lib/i18n";
import { authorizeUrl, randomToken } from "@/lib/oauth";
import { readReauth } from "@/lib/reauth";
import { forgotPasswordHref } from "@/lib/resetLink";
import { redirectExternal, redirectTo, withCookies } from "@/lib/respond";
import { txCookie } from "@/lib/session";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const cfg = requestConfig(request);
  if (!cfg.authConfigured) return redirectTo(cfg, "/signed-out?reason=unavailable", 307, request.nextUrl.origin);
  const next = safeNext(request.nextUrl.searchParams.get("next"));
  const forgot = request.nextUrl.searchParams.get("forgot") === "1";
  if (forgot && ownPasswordResetEnabled(cfg)) return redirectTo(cfg, forgotPasswordHref(true, next), 307, request.nextUrl.origin);
  // The managed-login page speaks the person's saved language, else English (AA-936; no Accept-Language).
  const locale = resolveLocale({ cookie: request.cookies.get(LOCALE_COOKIE)?.value });
  const app = isAppLaunch(next);
  const tx = { state: launchState(randomToken(), app), verifier: randomToken(48), nonce: randomToken(), next };
  if (app) console.info(JSON.stringify({ event: "crm_web_sign_in_started", launch: "app" }));
  if (forgot) console.info(JSON.stringify({ event: "crm_web_forgot_password_started" }));
  const reauth = forgot ? null : readReauth(cfg, request.cookies);
  if (reauth) console.info(JSON.stringify({ event: "crm_web_sign_in_started", reauth: true }));
  const res = redirectExternal(
    authorizeUrl(cfg, { ...tx, lang: langOf(locale), forgot, reauth: reauth !== null, loginHint: reauth?.em }),
  );
  return withCookies(res, [txCookie(cfg, tx)]);
}
