// web/components/finance/AgendaTiles.tsx — AA-1068 (crm-31): the Home "today" tiles (GET /reports/agenda): open
// proposals, deposits due this week, overdue payments, trips leaving soon with passport details missing, overdue AA
// invoices (owner / agent: null for the assistant, the tile is left out) and the next group departures with their
// travellers, each opening its work list. Counts only (no amount), so every role sees them. AA-1221 (S300 audit P0-11):
// a failed read shows the kit LoadError with Retry in the panel (it used to show nothing). AA-1129: the page reads the agenda once (readAgenda) and hands it to these tiles and to
// "Needs you"; a departure is named by its AA tour title and dated by its AA service date.
import Link from "next/link";
import { K, KpiTile } from "@/app/_kit";
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import { Panel } from "@/components/PageTitle";
import type { WebConfig } from "@/lib/config";
import { crmCall } from "@/lib/crmApi";
import { formatDate, type DateLocale } from "@/lib/dates";
import { type AgendaView, departureHref } from "@/lib/finance";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import type { Session } from "@/lib/session";

/** The agenda read Home shares between these tiles and "Needs you" (AA-1129: one call per page). Null on a failure. */
export async function readAgenda(cfg: WebConfig, session: Session): Promise<AgendaView | null> {
  const view = await crmCall<AgendaView>(cfg, session, "GET", "reports/agenda");
  return view.ok ? view.data : null;
}

export function AgendaTiles({ agenda: a, lang, locale }: { agenda: AgendaView | null; lang: Lang; locale: DateLocale }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  if (!a) {
    return (
      <Panel title={tr("agenda.title")} testId="crm-home-agenda">
        <LoadErrorRefresh bare what={tr("loadError.agenda")} testId="crm-home-agenda-error" />
      </Panel>
    );
  }
  const tile = (testId: string, label: string, value: number, href: string, tone?: "warning" | "danger", hint?: string) => (
    <Link href={href} style={{ textDecoration: "none", color: "inherit", minWidth: 0 }}>
      <KpiTile size="sm" testId={testId} label={label} value={String(value)} valueTone={value > 0 ? tone : undefined} hint={hint} />
    </Link>
  );
  return (
    <Panel title={tr("agenda.title")} testId="crm-home-agenda">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        {tile("agenda-proposals", tr("agenda.openProposals"), a.open_proposals, "/pipeline")}
        {tile("agenda-deposits", tr("agenda.depositsDue"), a.deposits_due_week, "/payments", "warning")}
        {tile("agenda-overdue", tr("agenda.overdue"), a.overdue_instalments, "/payments", "danger")}
        {tile("agenda-passports", tr("agenda.passports"), a.passport_missing, "/travelling", "warning", fmt(tr("agenda.passportsHint"), { days: a.passport_days }))}
        {a.aa_overdue_invoices !== null && tile("agenda-aa-overdue", tr("agenda.aaOverdue"), a.aa_overdue_invoices, "/aa-bookings", "danger")}
      </div>
      <h3 style={{ margin: "14px 0 6px", fontSize: 12.5, color: K.muted, fontWeight: 600 }}>{tr("agenda.nextDepartures")}</h3>
      {a.next_departures.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{fmt(tr("agenda.noDepartures"), { days: a.departure_days })}</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6, fontSize: 13 }} data-testid="agenda-departures">
          {a.next_departures.map((d) => (
            <li key={d.departure_ref} style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {/* AA-1129: the AA tour's title, the ref only for a group code with no AA line. */}
              <Link href={departureHref(d.departure_ref)} style={{ overflowWrap: "anywhere" }}>{d.title || d.departure_ref}</Link>
              <span style={{ color: K.muted }}>
                {fmt(tr("agenda.departure"), { date: d.start_date ? formatDate(d.start_date, locale) : "—", trips: d.trips, pax: d.pax })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
