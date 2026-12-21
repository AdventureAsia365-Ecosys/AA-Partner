// web/app/(crm)/page.tsx — Home (A-01, design v3 §2.2): KPI tiles, "Needs you", the getting-started checklist.
// AA-935 builds the frame with empty values; the numbers arrive with the cards that create trips (AA-936 and later);
// AA-966: the KPI tiles (components/reports/HomeTiles.tsx). AA-1068: the "today" tiles above them
// (components/finance/AgendaTiles.tsx). AA-1129 (S283 audit row 2): "Needs you" is built from the same agenda read
// (components/home/NeedsYou.tsx), no longer a fixed empty state.
// AA-962 (card CRM-31, Fix E2): the checklist is the agency's own (GET /crm/v1/onboarding): the three required steps,
// then the optional ones not done and not on "Later", each linking to its setup page; the full list, the marks and the
// shared-responsibility acknowledgement are on /onboarding.
// AA-1395 (root ADR 0025 d8, Jira PR-38): Home is the agency Today, the landing of every CRM member (lib/landing.ts):
// the role strip first (components/home/AgencyToday.tsx, GET /crm/v1/today, plus the Content studio rows for a member
// with a studio seat; it replaces the "Needs you" panel), then "What you sell" (AA tours with AA's prices to the
// agency, read only, streamed: components/home/WhatYouSell.tsx), then the KPIs (the today tiles, the 12-month tiles)
// and the getting-started checklist. One column on a phone.
import { CheckCircle2, Circle } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { K } from "@/app/_kit";
import { Panel, PageTitle } from "@/components/PageTitle";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { formatDate } from "@/lib/dates";
import { HomeTiles } from "@/components/reports/HomeTiles";
import { AgendaTiles, readAgenda } from "@/components/finance/AgendaTiles";
import { AgencyToday } from "@/components/home/AgencyToday";
import { WhatYouSell, WhatYouSellLoading } from "@/components/home/WhatYouSell";
import { TODAY_PATH, type TodayView } from "@/lib/agencyToday";
import { linkOpens, tabsOf, type Role } from "@/lib/nav";
import { studioAccess } from "@/lib/studioAccess";
import { NewTripDrawer } from "@/components/pipeline/NewTripDrawer";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { homeSteps, type OnboardingView } from "@/lib/onboarding";
import type { WebConfig } from "@/lib/config";
import { serverContext } from "@/lib/serverContext";
import type { Session } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { lang, locale } = ctx;
  const { session } = await serverContext();
  const onboarding = session ? await crmCall<OnboardingView>(ctx.cfg, session, "GET", "onboarding") : null;
  const view = onboarding && onboarding.ok ? onboarding.data : null;
  const steps = view ? homeSteps(view) : [];
  const reads = await todayReads(ctx.cfg, session);
  const { agenda, seat, builtAt } = reads;
  const today = visibleToday(reads.today, ctx.role, tabsOf(ctx.me));
  return (
    // minmax(0, 1fr): a wide child never stretches the page past a 390 px phone (S254 lesson).
    <div style={{ display: "grid", gap: 16, gridTemplateColumns: "minmax(0, 1fr)" }} data-testid="crm-home">
      <HomeHeader
        title={`${t(lang, "home.title")} · ${ctx.me.display_name ?? ""}`}
        subtitle={`${formatDate(new Date(), locale)} · ${t(lang, "home.subtitle")}`}
        lang={lang}
        newTrip={Boolean(session)}
      />
      <AgencyToday
        view={today}
        role={ctx.role}
        lang={lang}
        locale={locale}
        studioSeat={seat}
        tenantId={ctx.me.tenant_id}
        builtAt={builtAt}
      />
      {session && (
        <Suspense fallback={<WhatYouSellLoading lang={lang} />}>
          <WhatYouSell cfg={ctx.cfg} session={session} me={ctx.me} lang={lang} locale={locale} />
        </Suspense>
      )}
      <AgendaTiles agenda={agenda} lang={lang} locale={locale} />
      {session && <HomeTiles cfg={ctx.cfg} session={session} lang={lang} locale={locale} />}
      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(min(280px, 100%), 1fr))" }}>
        <Panel title={t(lang, "home.checklist")} testId="crm-home-checklist">
          {view ? (
            <>
              <p style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }} data-testid="crm-home-progress">
                {fmt(t(lang, "onb.progress"), { done: view.required_done, total: view.required_total })}
              </p>
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
                {steps.map((s) => (
                  <li key={s.key} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13.5 }}>
                    {s.done ? (
                      <CheckCircle2 size={18} color={K.success} aria-hidden style={{ flex: "none" }} />
                    ) : (
                      <Circle size={18} color={K.muted2} aria-hidden style={{ flex: "none" }} />
                    )}
                    <span style={{ minWidth: 0 }}>
                      {s.done ? (
                        <span style={{ color: K.muted, textDecoration: "line-through" }}>{t(lang, `onb.step.${s.key}` as MessageKey)}</span>
                      ) : (
                        <Link href={s.href} style={{ color: K.accentDeep }}>
                          {t(lang, `onb.step.${s.key}` as MessageKey)}
                        </Link>
                      )}
                      {s.required && !s.done && <span style={{ fontSize: 11.5, color: K.muted }}> · {t(lang, "onb.required")}</span>}
                    </span>
                  </li>
                ))}
              </ul>
              <p style={{ margin: "12px 0 0", fontSize: 13 }}>
                <Link href="/onboarding" style={{ color: K.accentDeep, fontWeight: 500 }} data-testid="crm-home-onboarding">
                  {t(lang, "onb.open")} →
                </Link>
              </p>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{t(lang, "onb.error")}</p>
          )}
        </Panel>
      </div>
    </div>
  );
}

/** AA-1433: the Today rows without those that open the list page of a tab the member does not see (lib/nav.ts
 *  linkOpens); a row opening a record still shows, its page opens. */
function visibleToday(today: TodayView | null, role: Role, tabs: string[] | null): TodayView | null {
  return today && { ...today, rows: today.rows.filter((r) => linkOpens(r.href, role, tabs)) };
}

/** AA-1395: the reads of the agency Today, side by side: the agenda (KPI tiles), the role strip's rows and whether
 *  the person holds a Content studio seat here (lib/studioAccess.ts, memoised). No session: nothing. */
async function todayReads(cfg: WebConfig, session: Session | null) {
  const builtAt = Date.now();
  if (!session) return { agenda: null, today: null, seat: false, builtAt };
  const [agenda, today, seat] = await Promise.all([
    readAgenda(cfg, session),
    crmCall<TodayView>(cfg, session, "GET", TODAY_PATH),
    cfg.cisApiUrl ? studioAccess(cfg.cisApiUrl, session) : Promise.resolve("unknown"),
  ]);
  return { agenda, today: today.ok ? today.data : null, seat: seat === "yes", builtAt };
}

/** AA-1262: the page title with "New trip" beside it (S300 audit T2: no "new" action anywhere on Home). */
function HomeHeader({ title, subtitle, lang, newTrip }: { title: string; subtitle: string; lang: Lang; newTrip: boolean }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start", justifyContent: "space-between" }}>
      <PageTitle title={title} subtitle={subtitle} />
      {newTrip && <NewTripDrawer lang={lang} variant="secondary" />}
    </div>
  );
}
