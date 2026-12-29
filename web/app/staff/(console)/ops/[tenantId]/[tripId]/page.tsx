// web/app/staff/(console)/ops/[tenantId]/[tripId]/page.tsx — S-02, one release for AA ground operations (AA-1019; API
// GET /crm/staff/v1/agencies/{tenant}/trips/{trip}/ops-release, group crm-ops). Every render is one view: the API adds
// 1 to view_count and writes "AA ops viewed trip X" to the agency's access log (the board links here with prefetch off,
// so only a real open counts; a navigation from another origin gets the OpenStep first, review finding B1). 404
// release_not_found = no confirmed AA line now, or withdrawn.
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, ErrorState, Fact, FactList, K, KitLink } from "@/app/_kit";
import { LocalTime } from "@/components/LocalTime";
import { Panel, PageTitle } from "@/components/PageTitle";
import { ManifestDownload } from "@/components/staff/ManifestDownload";
import { OpenStep } from "@/components/staff/OpenStep";
import { ReleaseTravellers } from "@/components/staff/ReleaseTravellers";
import { formatDate } from "@/lib/dates";
import { fmt, plural, t } from "@/lib/i18n";
import { staffCall } from "@/lib/staffApi";
import {
  departureHref, missingItems, partyText, refusalKey, releaseHref, shortRef,
  tripName, uuidParam, type Release,
} from "@/lib/staffConsole";
import { staffContext } from "@/lib/staffContext";

export const dynamic = "force-dynamic";

const mono = "ui-monospace, SFMono-Regular, Menlo, monospace";

export default async function StaffReleasePage({ params }: { params: Promise<{ tenantId: string; tripId: string }> }) {
  const raw = await params;
  const tenantId = uuidParam(raw.tenantId);
  const tripId = uuidParam(raw.tripId);
  if (!tenantId || !tripId) notFound();
  const { cfg, session, lang, locale, foreignNavigation } = await staffContext();
  const back = (
    <Link href="/staff/ops" style={{ fontSize: 13 }}>
      ← {t(lang, "staff.back")}
    </Link>
  );
  if (!session || !session.groups.includes("crm-ops")) {
    return (
      <div style={{ display: "grid", gap: 12 }}>
        {back}
        <ErrorState message={t(lang, "staff.noAccess")} />
      </div>
    );
  }
  if (foreignNavigation) return <OpenStep href={releaseHref(tenantId, tripId)} back={back} lang={lang} />;
  const res = await staffCall<Release>(cfg, session, "GET", `agencies/${tenantId}/trips/${tripId}/ops-release`);
  if (!res.ok) {
    const message =
      res.status === 404 ? t(lang, "staff.release.notFound") : t(lang, res.status === 0 || res.status >= 500 ? "staff.error.api" : refusalKey(res.detail));
    return (
      <div style={{ display: "grid", gap: 12 }}>
        {back}
        <ErrorState message={message} />
      </div>
    );
  }
  const r = res.data;
  const doc = r.document;
  const day = (iso: string | null) => (iso ? formatDate(iso.slice(0, 10), locale) : "—");
  // AA-1220: the trip is named by its AA tour and start date; the id is a secondary reference, never the title
  const lines = [...doc.lines].sort((a, b) => (a.service_from ?? "9999").localeCompare(b.service_from ?? "9999"));
  const name = tripName({ tour: lines.find((ln) => ln.title)?.title, start: doc.trip.start_date }, (iso) => day(iso));
  // the time inside the sentence is a component: it is in the reader's own zone once the page is live (AA-1340)
  const [versionBefore, versionAfter] = fmt(t(lang, "staff.release.version"), { n: r.payload_version }).split("{date}");
  return (
    <div style={{ display: "grid", gap: 16, gridTemplateColumns: "minmax(0, 1fr)" }} data-testid="staff-release">
      {back}
      <PageTitle
        title={name || t(lang, "staff.trip.unnamed")}
        subtitle={plural(lang, "staff.release.viewNote", r.view_count)}
      />
      <Panel title={t(lang, "staff.release.summary")}>
        <FactList layout="rows">
          <Fact label={t(lang, "staff.release.agency")}>{doc.trip.agency_name || t(lang, "staff.agency.unnamed")}</Fact>
          <Fact label={t(lang, "staff.trip.reference")}>
            <span style={{ fontFamily: mono, fontSize: 12 }} data-testid="staff-release-ref">{doc.trip.trip_ref}</span>
          </Fact>
          <Fact label={t(lang, "staff.release.timezone")}>{doc.trip.agency_timezone}</Fact>
          <Fact label={t(lang, "staff.release.dates")}>
            {day(doc.trip.start_date)} – {day(doc.trip.end_date)}
          </Fact>
          <Fact label={t(lang, "staff.release.party")}>
            {partyText(lang, doc.trip.adults, doc.trip.children)}
          </Fact>
          <Fact label={t(lang, "staff.ops.col.completeness")}>
            <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <Badge tone={r.complete ? "success" : "warning"}>
                {r.complete
                  ? t(lang, "staff.ops.complete")
                  : fmt(t(lang, "staff.ops.incomplete"), { complete: r.completeness.complete, n: r.completeness.travellers })}
              </Badge>
              {missingItems(r.completeness).map((m) => (
                <span key={m.item} style={{ fontSize: 12, color: K.muted }}>
                  {fmt(t(lang, `staff.ops.missing.${m.item}`), { n: m.n })}
                </span>
              ))}
            </span>
          </Fact>
          <Fact label={t(lang, "staff.ops.col.deletion")}>
            <span data-testid="staff-release-purge">
              {r.purge_at && r.days_to_purge !== null
                ? fmt(t(lang, "staff.release.purge"), { date: day(r.purge_at), n: r.days_to_purge })
                : t(lang, "staff.ops.purgeUnknown")}
            </span>
          </Fact>
        </FactList>
        <div style={{ display: "grid", gap: 6, marginTop: 12, fontSize: 13, color: K.body }}>
          <span>
            {versionBefore}
            {r.refreshed_at ? <LocalTime iso={r.refreshed_at} locale={locale} /> : "—"}
            {versionAfter}
          </span>
          {r.incident_admin_url ? (
            <span>
              <KitLink look="external" href={r.incident_admin_url} data-testid="staff-release-incident-link">
                {t(lang, "staff.ops.incident")}
              </KitLink>
            </span>
          ) : (
            <span style={{ color: K.muted }}>{t(lang, "staff.ops.incidentMissing")}</span>
          )}
        </div>
      </Panel>
      <Panel title={t(lang, "staff.release.lines")}>
        <div style={{ display: "grid", gap: 8 }}>
          {lines.map((ln) => (
            <div key={ln.booking_line_id} style={{ display: "grid", gap: 2, fontSize: 13 }} data-testid="staff-release-line">
              <span style={{ color: K.ink, fontWeight: 600 }}>{ln.title ?? t(lang, "staff.trip.unnamed")}</span>
              <span style={{ color: K.body }}>
                {t(lang, "staff.release.line.service")}: {day(ln.service_from)} – {day(ln.service_to)}
              </span>
              {/* the references ops paste into the Booking admin: short form shown, the full id in the tooltip */}
              <span style={{ color: K.muted, fontSize: 12, fontFamily: mono, overflowWrap: "anywhere" }}
                title={[ln.departure_id, ln.bk_booking_id].filter(Boolean).join(" · ") || undefined}>
                {fmt(t(lang, "staff.release.line.refs"), { departure: shortRef(ln.departure_id) || "—",
                  booking: shortRef(ln.bk_booking_id) || "—" })}
              </span>
              {departureHref(r.departures_admin_url, ln.departure_id) && (
                <a href={departureHref(r.departures_admin_url, ln.departure_id) ?? undefined} target="_blank"
                  rel="noopener noreferrer" style={{ fontSize: 12 }} data-testid="staff-release-departure-link">
                  {t(lang, "staff.release.line.openDeparture")} ↗
                </a>
              )}
            </div>
          ))}
        </div>
      </Panel>
      <Panel title={t(lang, "staff.release.travellers")}>
        <ReleaseTravellers travellers={doc.travellers} lang={lang} />
      </Panel>
      <Panel title={t(lang, "staff.manifest.title")}>
        <ManifestDownload tenantId={tenantId} tripId={tripId} lang={lang} />
      </Panel>
      <p style={{ margin: 0, fontSize: 12, color: K.muted }}>{t(lang, "staff.audited")}</p>
    </div>
  );
}
