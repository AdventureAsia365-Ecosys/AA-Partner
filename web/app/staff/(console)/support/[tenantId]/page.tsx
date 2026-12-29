// web/app/staff/(console)/support/[tenantId]/page.tsx — S-04, one agency inside the caller's live support or emergency
// session (AA-1019 on the AA-971 API): the banner (amber support / red emergency, End session), the agency overview
// (settings with their labels, trips per stage) and its trips, read-only. Every read is checked again by the API (a grant the owner
// ended answers 403 support_session_ended on the very next page) and written to the agency's access log, so a navigation
// from another origin gets the OpenStep first (review finding B1). With no live session the page reads nothing more: the
// caller's latest session says why it is over (ended by the owner, by the caller, or its time is up; S262 finding D1).
import Link from "next/link";
import { notFound } from "next/navigation";
import { ErrorState, Fact, FactList } from "@/app/_kit";
import { Panel, PageTitle } from "@/components/PageTitle";
import { AgencyTrips } from "@/components/staff/AgencyTrips";
import { OpenStep } from "@/components/staff/OpenStep";
import { SessionBanner } from "@/components/staff/SessionBanner";
import { SessionHistory } from "@/components/staff/SessionHistory";
import { codeLabel } from "@/lib/accessLog";
import { t, type Lang } from "@/lib/i18n";
import { staffCall } from "@/lib/staffApi";
import { endedNoticeKey, liveSession, refusalKey, shortRef, TRIPS_PAGE, uuidParam, type MySessions, type Overview, type TripsPage } from "@/lib/staffConsole";
import { staffContext } from "@/lib/staffContext";
import { settingRows } from "@/lib/staffSettings";

export const dynamic = "force-dynamic";

/** The agency's name; without one, words plus the short reference as a second line that tells two agencies apart (AA-1340). */
function heading(lang: Lang, tenantId: string, name: string | null): { agencyName: string; reference?: string } {
  if (name) return { agencyName: name };
  return { agencyName: t(lang, "staff.agency.unnamed"), reference: `${t(lang, "staff.trip.reference")}: ${shortRef(tenantId)}` };
}

export default async function StaffAgencyPage({ params }: { params: Promise<{ tenantId: string }> }) {
  const tenantId = uuidParam((await params).tenantId);
  if (!tenantId) notFound();
  const { cfg, session, lang, locale, foreignNavigation } = await staffContext();
  if (!session) return <ErrorState message={t(lang, "staff.noAccess")} />;
  const back = (
    <Link href="/staff/support" style={{ fontSize: 13 }}>
      ← {t(lang, "staff.back")}
    </Link>
  );
  if (foreignNavigation) return <OpenStep href={`/staff/support/${tenantId}`} back={back} lang={lang} />;
  const mine = await staffCall<MySessions>(cfg, session, "GET", `agencies/${tenantId}/session`);
  if (!mine.ok) {
    if (mine.status === 404) notFound();
    return (
      <div style={{ display: "grid", gap: 12 }}>
        {back}
        <ErrorState message={t(lang, mine.status === 0 || mine.status >= 500 ? "staff.error.api" : refusalKey(mine.detail))} />
      </div>
    );
  }
  const { agencyName, reference } = heading(lang, tenantId, mine.data.agency_name);
  const live = liveSession(mine.data.sessions);
  const history = (
    <Panel title={t(lang, "staff.session.history")}>
      <SessionHistory sessions={mine.data.sessions} lang={lang} locale={locale} />
    </Panel>
  );
  const overview = live ? await staffCall<Overview>(cfg, session, "GET", `agencies/${tenantId}/overview`) : null;
  if (!live || !overview || !overview.ok) {
    const message = overview && !overview.ok ? refusalKey(overview.detail) : (endedNoticeKey(mine.data.sessions) ?? refusalKey("no_support_session"));
    return (
      <div style={{ display: "grid", gap: 12 }} data-testid="staff-agency-refused">
        {back}
        <PageTitle title={agencyName} subtitle={reference} />
        <ErrorState message={t(lang, message)} />
        {mine.data.sessions.length > 0 && history}
      </div>
    );
  }
  const trips = await staffCall<TripsPage>(cfg, session, "GET", `agencies/${tenantId}/trips`, {
    query: new URLSearchParams({ limit: String(TRIPS_PAGE) }),
  });
  const o = overview.data;
  return (
    <div style={{ display: "grid", gap: 16, gridTemplateColumns: "minmax(0, 1fr)" }} data-testid="staff-agency">
      {back}
      <SessionBanner session={live} agencyName={agencyName} lang={lang} locale={locale} />
      <PageTitle title={agencyName} subtitle={[reference, t(lang, "staff.audited")].filter(Boolean).join(" · ")} />
      <Panel title={t(lang, "staff.agency.overview")}>
        <FactList layout="rows">
          <Fact label={t(lang, "staff.agency.status")}>{o.status}</Fact>
          <Fact label={t(lang, "staff.agency.locale")}>{o.default_locale}</Fact>
          <Fact label={t(lang, "staff.agency.pipeline")}>
            {Object.entries(o.pipeline)
              .map(([stage, n]) => `${codeLabel(lang, "stage", stage)} ${n}`)
              .join(" · ") || "—"}
          </Fact>
        </FactList>
      </Panel>
      {o.settings && (
        <Panel title={t(lang, "staff.agency.settings")}>
          <FactList layout="rows">
            {settingRows(lang, o.settings, locale).map((r) => (
              <Fact key={r.key} label={r.label}>
                <span data-setting={r.key}>{r.value}</span>
              </Fact>
            ))}
          </FactList>
        </Panel>
      )}
      <Panel title={t(lang, "staff.agency.trips")}>
        {trips.ok ? (
          <AgencyTrips tenantId={tenantId} first={trips.data} lang={lang} locale={locale} />
        ) : (
          <ErrorState message={t(lang, refusalKey(trips.detail))} />
        )}
      </Panel>
      {history}
    </div>
  );
}
