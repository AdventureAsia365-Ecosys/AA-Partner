"use client";
// web/components/staff/OpsBoard.tsx — S-02, the AA ground operations board (AA-1019 on the AA-956 API; design v3 S-02,
// Fix B3): the releases of every agency departing in the window and the withdrawals of the last 14 days, without any
// personal data (agency, trip reference, dates, party size, completeness counts, the Booking departure ids, the
// deletion countdown, views). AA-1340: a row of the Today page opens one view of it (the line that names it, "Show all").
// "Open" goes to one release (that view is counted and shown to the agency). Incidents are
// flagged in the Booking staff admin (the link above the table), never here.
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { Badge, DataTable, K, SegmentedControl, TYPE } from "@/app/_kit";
import { useDisplayZone } from "@/components/useDisplayZone";
import { formatDate, formatInstant, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  boardFilter,
  boardWindows,
  departureHref,
  missingItems,
  purgeLabel,
  purgeTone,
  releaseHref,
  tripName,
  type Board,
  type BoardItem,
} from "@/lib/staffConsole";

const mono = "ui-monospace, SFMono-Regular, Menlo, monospace";

export function OpsBoard({ board, days, lang, locale }: { board: Board; days: number; lang: Lang; locale: DateLocale }) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const zone = useDisplayZone(null);
  const filter = boardFilter(board); // AA-1340: from the answer, never from the URL alone
  const day = (iso: string | null) => (iso ? formatDate(iso.slice(0, 10), locale) : "—");
  const columns = useMemo<ColumnDef<BoardItem, unknown>[]>(
    () => [
      {
        id: "agency",
        header: tr("staff.ops.col.agency"),
        accessorFn: (r) => r.agency_name ?? "",
        cell: ({ row }) => (
          <span style={{ display: "grid", gap: 2 }}>
            <span>{row.original.agency_name || tr("staff.agency.unnamed")}</span>
            {row.original.agency_status === "locked" && <Badge tone="warning">{tr("staff.ops.locked")}</Badge>}
          </span>
        ),
      },
      {
        id: "trip",
        header: tr("staff.ops.col.trip"),
        enableSorting: false,
        // AA-1220: the AA tour and start date name the trip; the short reference is a secondary line
        cell: ({ row }) => {
          const r = row.original;
          const name = tripName({ tour: r.tour_title, start: r.start_date }, (iso) => day(iso)) || tr("staff.trip.unnamed");
          return (
            <span style={{ display: "grid", gap: 2 }}>
              {r.status === "live" ? (
                <Link href={releaseHref(r.tenant_id, r.trip_id)} prefetch={false}>{name}</Link>
              ) : (
                <span style={{ color: K.muted }}>{name}</span>
              )}
              <span style={{ fontFamily: mono, fontSize: 11.5, color: K.muted }}>{r.trip_ref}</span>
            </span>
          );
        },
      },
      {
        id: "dates",
        header: tr("staff.ops.col.dates"),
        accessorFn: (r) => r.start_date ?? "9999",
        cell: ({ row }) => `${day(row.original.start_date)} – ${day(row.original.end_date)}`,
      },
      { id: "travellers", header: tr("staff.ops.col.travellers"), accessorFn: (r) => r.traveller_count },
      {
        id: "completeness",
        header: tr("staff.ops.col.completeness"),
        enableSorting: false,
        cell: ({ row }) => {
          const r = row.original;
          if (r.status !== "live") return "—";
          return (
            <span style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
              <Badge tone={r.complete ? "success" : "warning"}>
                {r.complete
                  ? tr("staff.ops.complete")
                  : fmt(tr("staff.ops.incomplete"), { complete: r.completeness.complete, n: r.completeness.travellers })}
              </Badge>
              {missingItems(r.completeness).map((m) => (
                <span key={m.item} style={{ fontSize: 11.5, color: K.muted }}>
                  {fmt(tr(`staff.ops.missing.${m.item}`), { n: m.n })}
                </span>
              ))}
              {r.t21_alerted && <Badge tone="danger">{fmt(tr("staff.ops.t21"), { days: board.t21_days ?? "" })}</Badge>}
            </span>
          );
        },
      },
      {
        id: "departures",
        header: tr("staff.ops.col.departures"),
        enableSorting: false,
        // AA-1220: a count, not a list of ids; the full ids stay in the tooltip, and one departure links to its page in
        // the Booking admin (several: each one is linked on the trip page)
        cell: ({ row }) => {
          const ids = row.original.departure_ids;
          if (!ids.length) return "—";
          const label = fmt(tr("staff.ops.departureCount"), { n: ids.length });
          const href = ids.length === 1 ? departureHref(board.departures_admin_url, ids[0]) : null;
          return href ? (
            <a href={href} target="_blank" rel="noopener noreferrer" title={ids[0]} data-testid="staff-ops-departure-link">
              {label} ↗
            </a>
          ) : (
            <span title={ids.join(", ")}>{label}</span>
          );
        },
      },
      {
        id: "deletion",
        header: tr("staff.ops.col.deletion"),
        accessorFn: (r) => r.days_to_purge ?? 99999,
        cell: ({ row }) => {
          if (row.original.status !== "live") return "—";
          const p = purgeLabel(row.original.days_to_purge);
          return (
            <span data-testid="staff-ops-purge" title={row.original.purge_at ? day(row.original.purge_at) : undefined}>
              <Badge tone={purgeTone(row.original.days_to_purge, board.purge_warning_days)} dot={false}>
                {fmt(tr(p.key), { n: p.n })}
              </Badge>
            </span>
          );
        },
      },
      { id: "views", header: tr("staff.ops.col.views"), accessorFn: (r) => r.view_count, cell: ({ row }) => plural(lang, "staff.ops.views", row.original.view_count) },
      {
        id: "status",
        header: tr("staff.ops.col.status"),
        enableSorting: false,
        cell: ({ row }) => {
          const r = row.original;
          if (r.status === "live") return <Badge tone="info">{tr("staff.ops.status.live")}</Badge>;
          return (
            <span style={{ display: "grid", gap: 2 }}>
              <Badge tone="neutral">{tr("staff.ops.status.withdrawn")}</Badge>
              <span style={{ fontSize: 11.5, color: K.muted }}>
                {fmt(tr("staff.ops.withdrawnOn"), { date: r.withdrawn_at ? formatInstant(r.withdrawn_at, locale, zone) : "—" })}
                {r.withdraw_reason ? ` (${tr(`staff.ops.reason.${r.withdraw_reason}`)})` : ""}
              </span>
            </span>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- labels follow lang/locale; the Booking link its base
    [lang, locale, zone, board.departures_admin_url, board.t21_days, board.purge_warning_days],
  );

  return (
    <div style={{ display: "grid", gap: 14, gridTemplateColumns: "minmax(0, 1fr)" }} data-testid="staff-ops-board">
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        {filter ? (
          <p data-testid="staff-ops-view" style={{ margin: 0, fontSize: TYPE.small, color: K.ink }}>
            {fmt(tr(`staff.ops.view.${filter.view}`), { days: filter.days })}{" "}
            <Link href="/staff/ops" prefetch={false} style={{ color: K.accentDeep }}>{tr("staff.ops.view.all")}</Link>
          </p>
        ) : (
          <SegmentedControl<string>
            label={tr("staff.ops.window")}
            options={boardWindows(board).map((n) => ({ value: String(n), label: fmt(tr("staff.ops.days"), { n }) }))}
            value={String(days)}
            onChange={(v) => router.push(`/staff/ops?days=${v}`)}
          />
        )}
        {board.incident_admin_url ? (
          <a
            href={board.incident_admin_url}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="staff-ops-incident-link"
            style={{ fontSize: 13, color: K.accentDeep }}
          >
            {tr("staff.ops.incident")} ↗
          </a>
        ) : (
          <span style={{ fontSize: 12.5, color: K.muted }}>{tr("staff.ops.incidentMissing")}</span>
        )}
      </div>
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{tr("staff.ops.incidentHelp")}</p>
      {!filter && typeof board.past_days === "number" && (
        <p data-testid="staff-ops-past" style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>
          {fmt(tr("staff.ops.pastNote"), { n: board.past_days })}
        </p>
      )}
      <DataTable<BoardItem>
        tableId="staff-ops-board"
        data={board.items}
        columns={columns}
        getRowId={(r) => `${r.tenant_id}:${r.trip_id}`}
        searchable={false}
        paginate={false}
        compact
        tableMinWidth={980}
        emptyTitle={tr(filter ? `staff.ops.view.${filter.view}.empty` : "staff.ops.empty")}
      />
      <p style={{ margin: 0, fontSize: 12, color: K.muted }}>{tr("staff.audited")}</p>
    </div>
  );
}
