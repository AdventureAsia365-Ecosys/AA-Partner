// web/app/(crm)/page.tsx — Home (A-01, design v3 §2.2): KPI tiles, "Needs you", the getting-started checklist.
// AA-935 builds the frame with empty values; the numbers arrive with the cards that create trips (AA-936 and later);
// AA-966: the KPI tiles (components/reports/HomeTiles.tsx). AA-1068: the "today" tiles above them
// (components/finance/AgendaTiles.tsx). AA-1129 (S283 audit row 2): "Needs you" is built from the same agenda read
// (components/home/NeedsYou.tsx), no longer a fixed empty state.
// AA-962 (card CRM-31, Fix E2): the checklist is the agency's own (GET /crm/v1/onboarding): the three required steps,
// then the optional ones not done and not on "Later", each linking to its setup page; the full list, the marks and the
// shared-responsibility acknowledgement are on /onboarding.
import { CheckCircle2, Circle } from "lucide-react";
import Link from "next/link";
import { K } from "@/app/_kit";
import { Panel, PageTitle } from "@/components/PageTitle";
import { crmCall } from "@/lib/crmApi";
import { crmContext } from "@/lib/crmContext";
import { formatDate } from "@/lib/dates";
import { HomeTiles } from "@/components/reports/HomeTiles";
import { AgendaTiles, readAgenda } from "@/components/finance/AgendaTiles";
import { NeedsYou } from "@/components/home/NeedsYou";
import { NewTripDrawer } from "@/components/pipeline/NewTripDrawer";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { homeSteps, type OnboardingView } from "@/lib/onboarding";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { lang, locale } = ctx;
  const { session } = await serverContext();
  const onboarding = session ? await crmCall<OnboardingView>(ctx.cfg, session, "GET", "onboarding") : null;
  const view = onboarding && onboarding.ok ? onboarding.data : null;
  const steps = view ? homeSteps(view) : [];
  const agenda = session ? await readAgenda(ctx.cfg, session) : null;
  return (
    <div style={{ display: "grid", gap: 16 }} data-testid="crm-home">
      <HomeHeader
        title={`${t(lang, "home.title")} · ${ctx.me.display_name ?? ""}`}
        subtitle={`${formatDate(new Date(), locale)} · ${t(lang, "home.subtitle")}`}
        lang={lang}
        newTrip={Boolean(session)}
      />
      <AgendaTiles agenda={agenda} lang={lang} locale={locale} />
      {session && <HomeTiles cfg={ctx.cfg} session={session} lang={lang} locale={locale} />}
      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
        <NeedsYou agenda={agenda} lang={lang} />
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

/** AA-1262: the page title with "New trip" beside it (S300 audit T2: no "new" action anywhere on Home). */
function HomeHeader({ title, subtitle, lang, newTrip }: { title: string; subtitle: string; lang: Lang; newTrip: boolean }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start", justifyContent: "space-between" }}>
      <PageTitle title={title} subtitle={subtitle} />
      {newTrip && <NewTripDrawer lang={lang} variant="secondary" />}
    </div>
  );
}
