// e2e/smoke-portal/icon.ts — S313 (lesson S255): headless Chromium never requests the site icon, so its 404 shows in no
// console or network check. Pure decisions (unit tests: web/tests/s313SiteIcon.test.ts).

/** The icon a browser fetches: the first `<link rel~=icon>`, or /favicon.ico when the page has none. */
export function iconUrl(hrefs: (string | null)[], pageUrl: string): string {
  return new URL(hrefs.find((h) => h) ?? '/favicon.ico', pageUrl).toString();
}

/** What is wrong with the icon's answer (redirects not followed: a sign-in page answers 200 too), or null. */
export function iconProblem(status: number, contentType: string | undefined): string | null {
  if (status !== 200) return `HTTP ${status}`;
  return /^image\//i.test(contentType ?? '') ? null : `content type ${contentType || 'missing'}, not an image`;
}
