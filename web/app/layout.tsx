// web/app/layout.tsx
// AA-935 — root layout of the CRM web. Same brand fonts as the CIS admin and portal (Fahkwang display, Poppins body,
// JetBrains Mono for ids) and the same theme restore script as the portal: the kit core's, bound to `cis_theme` on this
// origin by _kit/local/theme.ts (light | dark | absent = system), so there is no flash of the wrong theme. <html lang>
// follows the resolved locale. S262 (AA-957): <html> carries no data-theme from the server (the restore script is
// the only writer before paint), and _kit/local/ThemeKeeper applies the stored choice again whenever React rebuilds
// the document (a failed hydration re-renders the root on the client and drops the attributes the script set).
import type { Metadata, Viewport } from "next";
// AA-994 S2a: the `--aa-*` palette is the vendored kit core's tokens.css (no PostCSS in this app, so it is imported
// here, before globals.css, rather than by a CSS @import).
import "./_kit/core/tokens.css";
// AA-1199 (S300 audit Q5): the kit's two-tone keyboard focus (zero specificity; unlayered, as every rule of this app).
import "./_kit/core/focus.css";
import "./globals.css";
import { headers } from "next/headers";
// AA-1199 (S300 audit Q15): the brand fonts are self-hosted by next/font through the kit core (no Google Fonts request
// at run time; the hosts left the CSP in lib/securityHeaders.ts).
import { KIT_FONT_CLASS } from "./_kit/core/fonts";
import { serverContext } from "@/lib/serverContext";
import { t } from "@/lib/i18n";
import { NONCE_HEADER } from "@/lib/securityHeaders";
import { themeStore } from "./_kit/local/theme";
import { ThemeKeeper } from "./_kit/local/ThemeKeeper";
import { WebVitalsReporter } from "./_kit/core/WebVitalsReporter";
import { WEB_VITALS_PATH } from "@/lib/hosts";

const SIDEBAR_RESTORE = `(function(){try{var s=localStorage.getItem('cis_sidebar');document.documentElement.setAttribute('data-sidebar',s==='collapsed'?'collapsed':'expanded');}catch(e){document.documentElement.setAttribute('data-sidebar','expanded');}})();`;

const PARTNER_METADATA: Metadata = {
  title: "Adventure Asia Partner",
  description: "Adventure Asia partner CRM",
  robots: { index: false, follow: false },
};

// AA-1129 (P5, S283 audit): the client host is the agency's white-label site for its travellers, so its default tab
// title never names the partner app (a page sets its own, e.g. the inquiry form "Plan your trip with <agency>").
export async function generateMetadata(): Promise<Metadata> {
  if ((await headers()).get("x-aa-host-kind") !== "client") return PARTNER_METADATA;
  const { lang } = await serverContext();
  return { title: t(lang, "client.host.title"), robots: { index: false, follow: false } };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// AA-1111 (S284): the CSP allows a script only with this request's nonce (proxy.ts sets x-nonce).
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { lang } = await serverContext();
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <html lang={lang} className={KIT_FONT_CLASS} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeStore.restoreScript }} />
        {/* AA-1036: the Content studio's sidebar rail (`cis_sidebar`, core/sidebarStore.ts) before paint, as in the
            studio app's root layout; only the studio's CSS reads data-sidebar. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: SIDEBAR_RESTORE }} />
      </head>
      <body>
        <ThemeKeeper />
        {children}
        {/* AA-1201: Web Vitals of each page view (partner, client and academy hosts) to the CIS ingest through
            app/web-vitals/route.ts; shown on the CIS admin page Platform › Web Vitals. */}
        <WebVitalsReporter endpoint={WEB_VITALS_PATH} />
      </body>
    </html>
  );
}
