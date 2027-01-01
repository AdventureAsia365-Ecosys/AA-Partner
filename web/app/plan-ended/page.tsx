// web/app/plan-ended/page.tsx — AA-1189 D6: "Your CRM plan has ended". lib/crmContext.ts sends every CRM page here once
// the agency's CRM plan ended and its grace period is over (/crm/v1/me plan_lapse.state "ended", lib/planLapse.ts);
// the API then refuses every CRM agency route (403 crm_not_entitled) except the few this page uses. Outside the CRM
// shell (whose sidebar would only lead back here), on the kit's centred card like the agency chooser:
//   - the date the CRM closed and the renewal message (setting crm.plan.renew_message, in the person's language);
//   - the owner: the add-ons with the CRM's request button (GET /add-ons, POST /add-on-requests: the renewal request
//     goes to Adventure Asia through CIS), the data export and data-request log (/data/*) and leaving AA Partner
//     (/lifecycle/offboarding*, the OffboardingPanel of Settings > Data and privacy: export, then erase); another
//     role is told to ask the owner;
//   - every member: their own calendar connections with Disconnect (GET /calendar/connections, POST
//     /calendar/connections/{id}/disconnect), shown only when they have one (S299 follow-up);
//   - Open Content studio (when CIS lists the agency among the person's studios), Switch agency (more than one active
//     agency), Sign out.
// Every call is a route app.plan_lapse.EXEMPT_ROUTES leaves open (tests/planLapse.test.ts reads both). When the plan is
// live (it never ended, or it was renewed: /me cannot tell them apart) the card says the CRM is open and links to it.
import Link from "next/link";
import { redirect } from "next/navigation";
import { Button, ErrorState, K } from "@/app/_kit";
import { CenteredCard } from "@/components/CenteredCard";
import { ReadSection } from "@/components/ReadSection";
import { AddOnsView } from "@/components/settings/AddOnsView";
import { DataExportsView } from "@/components/settings/DataExportsView";
import { DataRequestsView } from "@/components/settings/DataRequestsView";
import { type OffboardingAnswer, OffboardingPanel } from "@/components/settings/OffboardingPanel";
import { PlanEndedCalendar } from "@/components/plan/PlanEndedCalendar";
import { type AddOnList, loadErrorKey } from "@/lib/addOns";
import type { CalendarConnectionsView } from "@/lib/calendarSync";
import type { WebConfig } from "@/lib/config";
import { type ApiResult, crmCall, fetchMe, fetchMemberships } from "@/lib/crmApi";
import { type DateLocale, formatDate } from "@/lib/dates";
import { withRefreshMarker } from "@/lib/hosts";
import { fmt, type Lang, t } from "@/lib/i18n";
import { accountingYears } from "@/lib/lifecycle";
import { CRM_HOME_PATH, contentStudioHref } from "@/lib/nav";
import { PLAN_ENDED_PATH, type PlanLapse, planLapseOf, renewText } from "@/lib/planLapse";
import type { ExportsView, RequestsView } from "@/lib/portability";
import { serverContext } from "@/lib/serverContext";
import { accessValid, type Session } from "@/lib/session";
import { studioAccess, studioLink } from "@/lib/studioAccess";

export const dynamic = "force-dynamic";

const heading: React.CSSProperties = { margin: "8px 0 0", fontSize: 15, color: K.ink };
const link: React.CSSProperties = { fontSize: 13 };

/** Where a refused /me sends the person (the same answers as lib/crmContext.ts); null = show the API error. */
function refusedTarget(status: number, detail: string): string | null {
  if (status === 401) return `/auth/refresh?next=${encodeURIComponent(withRefreshMarker(PLAN_ENDED_PATH))}`;
  if (status === 403 && detail === "tenant_locked") return "/select-agency?manual=1&locked=1";
  if (status === 403 || status === 409 || status === 400) return "/select-agency?manual=1";
  return null;
}

/** The owner's part: ask Adventure Asia for the CRM again, take the agency's data out, or leave AA Partner. */
async function OwnerPart({
  cfg,
  session,
  tenantId,
  lang,
  locale,
}: {
  cfg: WebConfig;
  session: Session;
  tenantId: string;
  lang: Lang;
  locale: DateLocale;
}) {
  const [addOns, exportsView, requestsView, leaving] = await Promise.all([
    crmCall<AddOnList>(cfg, session, "GET", "add-ons"),
    crmCall<ExportsView>(cfg, session, "GET", "data/exports"),
    crmCall<RequestsView>(cfg, session, "GET", "data/requests"),
    crmCall<OffboardingAnswer>(cfg, session, "GET", "lifecycle/offboarding"),
  ]);
  return (
    <>
      <h2 style={heading}>{t(lang, "plan.ended.renew")}</h2>
      {addOns.ok ? (
        <AddOnsView list={addOns.data} lang={lang} locale={locale} />
      ) : (
        <ErrorState message={t(lang, loadErrorKey(addOns.status, addOns.detail))} />
      )}
      <h2 style={heading}>{t(lang, "plan.ended.data")}</h2>
      <ReadSection result={exportsView} what={t(lang, "loadError.dataExports")} testId="data-exports-error">
        {(d) => <DataExportsView view={d} lang={lang} locale={locale} />}
      </ReadSection>
      <ReadSection result={requestsView} what={t(lang, "loadError.dataRequests")} testId="data-requests-error">
        {(d) => <DataRequestsView view={d} lang={lang} locale={locale} />}
      </ReadSection>
      <LeavingPart leaving={leaving} tenantId={tenantId} lang={lang} locale={locale} />
    </>
  );
}

/** Leaving AA Partner (the offboarding panel of Settings > Data and privacy), with the dry-run notice when deletions
 *  only count (Terraform floor or the admin switch, as on that page). */
function LeavingPart({
  leaving,
  tenantId,
  lang,
  locale,
}: {
  leaving: ApiResult<OffboardingAnswer>;
  tenantId: string;
  lang: Lang;
  locale: DateLocale;
}) {
  if (!leaving.ok) return <ErrorState message={t(lang, "data.error")} />;
  return (
    <>
      {leaving.data.deletion_dry_run && (
        <p data-testid="data-dry-run" style={{ margin: 0, fontSize: 13, color: K.amber }}>
          {t(lang, "data.dryRun")}
        </p>
      )}
      <OffboardingPanel
        offboarding={leaving.data.offboarding ?? null}
        backupPurgeDays={leaving.data.backup_purge_days ?? 0}
        coolOffHours={leaving.data.offboarding_cool_off_hours ?? 0}
        accountingRecords={leaving.data.accounting_records ?? []}
        accountingYears={accountingYears(leaving.data)}
        tenantId={tenantId}
        lang={lang}
        locale={locale}
      />
    </>
  );
}

/** Open Content studio (when the person has the agency's studio), Switch agency (several agencies), Sign out. */
async function Links({ cfg, session, lang }: { cfg: WebConfig; session: Session; lang: Lang }) {
  const memberships = await fetchMemberships(cfg, session);
  const studioHref = contentStudioHref(cfg.contentStudioUrl, cfg.publicOrigin);
  const contentHref = studioLink(studioHref, studioHref ? await studioAccess(cfg.cisApiUrl, session) : "unknown");
  const active = memberships.ok ? memberships.data.filter((m) => m.tenant_status === "active").length : 0;
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {contentHref && (
        <a href={contentHref} data-testid="plan-ended-studio" style={link}>
          {t(lang, "plan.ended.studio")}
        </a>
      )}
      {active > 1 && (
        <Link href="/select-agency?manual=1" data-testid="plan-ended-switch" style={link}>
          {t(lang, "plan.ended.switch")}
        </Link>
      )}
      <form action="/auth/sign-out" method="post">
        <Button type="submit" variant="ghost">
          {t(lang, "shell.signOut")}
        </Button>
      </form>
    </div>
  );
}

function EndedNotice({ lapse, agency, lang, locale }: { lapse: PlanLapse; agency: string; lang: Lang; locale: DateLocale }) {
  return (
    <div role="alert" data-testid="plan-ended" style={{ display: "grid", gap: 6 }}>
      <h1 style={{ margin: 0, fontSize: 18, color: K.danger }}>{t(lang, "plan.ended.title")}</h1>
      <p style={{ margin: 0, fontSize: 13.5, color: K.ink }}>
        {fmt(t(lang, "plan.ended.help"), { agency, date: formatDate(lapse.grace_ends_at, locale) })}
      </p>
      <p data-testid="plan-ended-renew-message" style={{ margin: 0, fontSize: 13.5, color: K.ink }}>
        {renewText(lapse, lang)}
      </p>
    </div>
  );
}

/** Every member: their own calendar connections (none: nothing shown; a refusal: nothing shown, the rest still works). */
async function CalendarPart({ cfg, session, lang }: { cfg: WebConfig; session: Session; lang: Lang }) {
  const view = await crmCall<CalendarConnectionsView>(cfg, session, "GET", "calendar/connections");
  return <PlanEndedCalendar connections={view.ok ? view.data.connections : []} lang={lang} />;
}

function CrmOpen({ lang }: { lang: Lang }) {
  return (
    <CenteredCard testId="crm-plan-ended">
      <p data-testid="plan-ended-active" style={{ margin: 0, fontSize: 14, color: K.ink }}>
        {t(lang, "plan.ended.active")}
      </p>
      <a href={CRM_HOME_PATH} style={link}>
        {t(lang, "plan.ended.openCrm")}
      </a>
    </CenteredCard>
  );
}

export default async function PlanEndedPage() {
  const { cfg, session, lang, locale } = await serverContext();
  const self = encodeURIComponent(PLAN_ENDED_PATH);
  if (!cfg.authConfigured) redirect("/signed-out?reason=unavailable");
  if (!accessValid(session)) redirect(`/auth/refresh?next=${self}`);
  if (!session.tid) redirect(`/auth/agency?next=${self}`);
  const me = await fetchMe(cfg, session);
  if (!me.ok) {
    const target = refusedTarget(me.status, me.detail);
    if (target) redirect(target);
    return (
      <CenteredCard testId="crm-plan-ended">
        <ErrorState message={t(lang, "error.api")} />
      </CenteredCard>
    );
  }
  const lapse = planLapseOf(me.data);
  if (lapse?.state !== "ended") return <CrmOpen lang={lang} />;
  return (
    <CenteredCard testId="crm-plan-ended" wide>
      <EndedNotice lapse={lapse} agency={me.data.display_name ?? me.data.tenant_id} lang={lang} locale={locale} />
      {me.data.member_role === "owner" ? (
        <OwnerPart cfg={cfg} session={session} tenantId={me.data.tenant_id} lang={lang} locale={locale} />
      ) : (
        <p data-testid="plan-ended-owner-only" style={{ margin: 0, fontSize: 13, color: K.muted }}>
          {t(lang, "plan.ended.ownerOnly")}
        </p>
      )}
      <CalendarPart cfg={cfg} session={session} lang={lang} />
      <Links cfg={cfg} session={session} lang={lang} />
    </CenteredCard>
  );
}
