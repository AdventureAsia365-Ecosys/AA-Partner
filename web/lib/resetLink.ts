// web/lib/resetLink.ts — AA-1276 slice 2 (root ADR 0006f amendment A2): where "Forgot your password?" leads. Its own
// small module (no Node API) so pages and the language switch can link to the reset page without loading the reset
// logic (lib/passwordReset.ts).

/** The CRM web's own "Forgot password" page (public under /auth/, lib/hosts.ts). */
export const RESET_PAGE_PATH = "/auth/forgot";

/** Where "Forgot your password?" leads: the own page (with where to go after signing in) when it runs, else managed
 *  login's reset page through /auth/sign-in?forgot=1 (AA-1397), as before. */
export function forgotPasswordHref(enabled: boolean, next: string): string {
  const q = `next=${encodeURIComponent(next)}`;
  return enabled ? `${RESET_PAGE_PATH}?${q}` : `/auth/sign-in?forgot=1&${q}`;
}
