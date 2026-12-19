// web/app/(crm)/layout.tsx
// AA-935 — every agency page: the signed-in agency context (lib/crmContext.ts: session, /me, memberships, locale)
// and the shell around the page. An unreachable API, or one that refuses a just-refreshed token, shows an error state
// instead of the shell.
// AA-1025 (S264): the "Open Content studio" link shows only when CIS lists the current agency among the person's studio
// memberships (lib/studioAccess.ts; kept when CIS cannot answer).
// AA-1261: "Switch agency" shows when the person can open more than one agency in the CRM or the Content studio (the
// one shared chooser, /select-agency).
// AA-1036 (R3): the amber "AI paused" banner when Adventure Asia switched the CRM's AI off for the whole app (/me
// ai_paused, from crm.llm_app_profile); the Trip planner entry opens the CRM's own Settings > Add-ons page for the
// owner (S269: a CRM-only owner has no studio; lib/addOns.ts).
// AA-963 (CRM-32): the global search config (GET search/config: off by default per agency, the kinds the member may
// see); Content pieces join the search only when CIS lists this agency among the person's studios ("yes").
// AA-1189 D6: the amber "CRM plan ended" banner while the grace days run (/me plan_lapse, lib/planLapse.ts).
// AA-1129 (P3): every CRM page sits inside the kit I18nProvider (the studio's fixed-language provider, StudioLang), so
// kit core text (DataTable "Columns", "1-4 of 4", "10 / page", Field hints) follows the person's language like the
// CRM's own dictionary does. Before, kit core fell back to English on every CRM page in VI.
// AA-1219: every CRM page sits inside the kit EnabledCurrenciesProvider (GET /currencies, read once here), so each kit
// CurrencySelect offers only the enabled currencies (USD only when the read fails).
// AA-1386: the installable-app head tags for an agency on preview (components/pwa/AgencyAppHead.tsx).
// AA-1433: the sidebar shows only the member's tabs (/me `tabs`), and a page of a tab the member does not see (a link,
// a bookmark, a typed address) shows "This page is not in your menu" instead of the page (components/team/TabGate.tsx).
// AA-1450: the shell's account menu links the one Plan and billing page (lib/plan.ts planPageHref). S316 live check: the
// Apps entries (lib/apps.ts crmApps) carry the owner's real Trip planner add-on state (GET /crm/v1/add-ons, as the studio
// reads CIS) and offer the Content studio when CIS says the person cannot open it.
import { EnabledCurrenciesProvider, ErrorState, PageFrame } from "@/app/_kit";
import { MailboxBanner } from "@/components/mail/MailboxBanner";
import { SupportBanner } from "@/components/support/SupportBanner";
import { RecoveryBanner } from "@/components/team/RecoveryBanner";
import { crmCall, type Membership } from "@/lib/crmApi";
import { CURRENCIES_PATH, enabledFrom, type CurrenciesView } from "@/lib/currencies";
import { crmContext } from "@/lib/crmContext";
import { dictionary, t } from "@/lib/i18n";
import { contentStudioHref, tabsOf } from "@/lib/nav";
import { TabGate } from "@/components/team/TabGate";
import { serverContext } from "@/lib/serverContext";
import type { WebConfig } from "@/lib/config";
import type { Session } from "@/lib/session";
import { agencyCount, studioAccess, studioLink, studioTenantIds } from "@/lib/studioAccess";
import { disconnected, type MailboxView } from "@/lib/mail";
import { bannerState, type SupportAccess } from "@/lib/supportAccess";
import type { Recovery } from "@/lib/team";
import { CrmShell } from "@/app/_kit/local/CrmShell";
import { StudioLang as AppLang } from "@/app/_kit/local/studio/StudioLang";
import { crmAddOns, crmApps, UNKNOWN_ADD_ONS } from "@/lib/apps";
import { planPageHref } from "@/lib/plan";
import { AiPausedBanner } from "@/components/ai/AiPausedBanner";
import { PlanGraceBanner } from "@/components/plan/PlanGraceBanner";
import { shellSearch } from "@/lib/searchServer";
import { AgencyAppHead } from "@/components/pwa/AgencyAppHead";

export const dynamic = "force-dynamic";

export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const ctx = await crmContext();
  if (ctx.apiDown) {
    const refused = ctx.reason === "refused";
    return (
      <AppLang lang={ctx.lang} locale={ctx.locale}>
        <PageFrame
          style={{ minHeight: "100vh", display: "grid", placeItems: "center", overflowY: "visible" }}
          testId={refused ? "crm-session-refused" : "crm-api-down"}
        >
          <div style={{ display: "grid", justifyItems: "center", gap: 8 }}>
            <ErrorState message={t(ctx.lang, refused ? "error.session" : "error.api")} />
            <a href={refused ? "/auth/sign-in?next=%2F" : "/"} style={{ fontSize: 13 }}>
              {t(ctx.lang, refused ? "auth.signIn" : "error.retry")}
            </a>
          </div>
        </PageFrame>
      </AppLang>
    );
  }
  // AA-939 (Q1 6.3): a pending owner recovery is shown to every member, with Cancel. A failed read shows no banner.
  const { session } = await serverContext();
  const pending = session ? await crmCall<{ recovery: Recovery | null }>(ctx.cfg, session, "GET", "recovery") : null;
  const recovery = pending && pending.ok ? pending.data.recovery : null;
  // AA-945 (R24): a disconnected mailbox holds every client message; the red banner says so on every page.
  const mail = session ? await crmCall<MailboxView>(ctx.cfg, session, "GET", "mailbox") : null;
  const down = disconnected(mail && mail.ok ? mail.data : null);
  // AA-971 (design §2.3): AA support (amber) or AA emergency access (red) in the agency, on every page, not dismissible.
  const support = session ? await crmCall<SupportAccess>(ctx.cfg, session, "GET", "support-access") : null;
  const supportView = support && support.ok ? support.data : null;
  const banner = bannerState(supportView);
  const studioHref = contentStudioHref(ctx.cfg.contentStudioUrl, ctx.cfg.publicOrigin);
  const studio = studioHref && session ? await studioAccess(ctx.cfg.cisApiUrl, session) : "unknown";
  const contentHref = studioLink(studioHref, studio);
  const [agencies, addOns] = await Promise.all([
    switchCount(ctx.cfg, session, ctx.memberships),
    session ? crmAddOns(ctx.cfg, session, ctx.role) : UNKNOWN_ADD_ONS,
  ]);
  const apps = crmApps(contentHref, ctx.role, { planner: addOns.planner, studioOffer: studio === "no" });
  const search = await shellSearch(ctx.cfg, session, { tenantId: ctx.me.tenant_id, lang: ctx.lang, studio });
  const currencies = await enabledOf(ctx.cfg, session);
  const tabs = tabsOf(ctx.me);
  return (
    <AppLang lang={ctx.lang} locale={ctx.locale}>
      <CrmShell
        dict={dictionary(ctx.lang)}
        role={ctx.role}
        tabs={tabs}
        agencyName={ctx.me.display_name ?? ctx.me.tenant_id}
        agencyCount={agencies}
        contentStudioHref={contentHref}
        apps={apps}
        planHref={planPageHref(ctx.cfg.contentStudioUrl, ctx.cfg.publicOrigin, studio)}
        locale={ctx.locale}
        syntheticBadge={ctx.cfg.environment !== "prod"}
        search={search}
      >
        <AgencyAppHead me={ctx.me} />
        {banner && (
          <SupportBanner state={banner} canManage={!!supportView?.can_manage} lang={ctx.lang} locale={ctx.locale} timeZone={supportView?.timezone ?? "UTC"} />
        )}
        {recovery && <RecoveryBanner recovery={recovery} lang={ctx.lang} locale={ctx.locale} />}
        {down.length > 0 && <MailboxBanner lang={ctx.lang} />}
        {ctx.me.ai_paused === true && <AiPausedBanner lang={ctx.lang} />}
        <PlanGraceBanner me={ctx.me} lang={ctx.lang} locale={ctx.locale} role={ctx.role} />
        <TabGate role={ctx.role} tabs={tabs} lang={ctx.lang}>
          <EnabledCurrenciesProvider currencies={currencies}>{children}</EnabledCurrenciesProvider>
        </TabGate>
      </CrmShell>
    </AppLang>
  );
}

/** AA-1261: the shared agency switcher counts the CRM agencies and the Content studios together (each agency once). */
async function switchCount(cfg: WebConfig, session: Session | null, memberships: Membership[]): Promise<number> {
  const active = memberships.filter((m) => m.tenant_status === "active").map((m) => m.tenant_id);
  return agencyCount(active, session ? await studioTenantIds(cfg.cisApiUrl, session) : null);
}

/** AA-1219: the enabled currencies for every kit CurrencySelect on the page; null (USD only) without a session or
 *  when the read fails. */
async function enabledOf(cfg: WebConfig, session: Session | null): Promise<string[] | null> {
  if (!session) return null;
  return enabledFrom(await crmCall<CurrenciesView>(cfg, session, "GET", CURRENCIES_PATH));
}
