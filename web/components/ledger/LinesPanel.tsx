"use client";
// web/components/ledger/LinesPanel.tsx — the trip workspace's Bookings tab (AA-944, card CRM-16; design v3 M6, R17,
// R18, R22, R25): Day | Item | Supplier | Conf no | Status | Cost | Sell | FX (rate @ date) | Collect. Cost, commission
// and the FX of cost are shown only when the API sent them (owner, agent: the assistant gets no money block). Actions:
// add a planning line, set the money (owner / agent), confirm (the agency's validation level decides; refusals are
// worded from their codes), cancel, delete a planning line. Adventure Asia lines are read-only (AA-947, CRM-19): they
// come from a Booking quote / hold / feed event; the row shows the AA status ("AA pending" while Booking has not
// answered, with the next try when it is down), "no longer offered", the hold expiry and the "from"-price warning, and
// offers only the asks the API lists (Hold, Confirm with AA, Release, Re-quote). "Add AA item" opens AaItemForm.
// S262 round 3: on a phone (< 768 px, the kit's cut) each line is a card with labelled rows, so Status (with a
// cancelled line's badge and fee note), Cost, Sell and Collect are never cut off to the right; the desktop table is
// unchanged. Between the cancel run's answer and the server refresh, a line's commission reads "Updating".
// AA-1069 (crm-053): "Request from suppliers" prepares one e-mail per supplier (SupplierRequestsPanel); a requested line
// shows when it was asked and whether the supplier replied, takes the supplier's confirmation number ("Record
// confirmation": saved and confirmed in one call) or goes back to planning.
// AA-1086: every line that is not cancelled says whether the trip's travellers see it, with a Show / Hide switch; an
// AA line is switchable once AA confirmed it (shown by default then; its travellers' voucher names the agency).
// AA-1147: a planning or requested agency line takes "Deadline and supplier" (LineServiceEdit): the lines an accepted
// proposal writes start without a deadline, so the agent sets it (or clears it), the supplier and the fold here.
// AA-1357: an AA line AA asked its suppliers about says "Waiting for supplier · due <time>" (agency timezone), then
// the answer (AaSupplierNote).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, Fragment, useContext, useState } from "react";
import type { CellContext, ColumnDef } from "@tanstack/react-table";
import { Badge, Button, CurrencySelect, DataTable, K, useEnabledCurrencies, useHydrated, useIsPhone, formatMoney } from "@/app/_kit";
import { defaultCurrency } from "@/app/_kit/core/currency";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { DateInput } from "@/components/DateInput";
import { SupplierRequestsPanel } from "@/components/catalogue/SupplierRequestsPanel";
import { AaItemForm } from "@/components/ledger/AaItemForm";
import { AaRepickNote } from "@/components/ledger/AaRepickNote";
import { AaSupplierNote } from "@/components/ledger/AaSupplierNote";
import { LineServiceEdit } from "@/components/ledger/LineServiceEdit";
import { useTripClosed, useTripUpdating } from "@/components/pipeline/TripClosed";
import { aaBadgeKey, aaErrorKey, aaResultKey, allowedAaActions, isRetrying, priceOptionCode, type AaAction } from "@/lib/aa";
import { AGENCY_ITEM_CATEGORIES } from "@/lib/agencyItems";
import { Panel } from "@/components/PageTitle";
import { useFormChanged } from "@/components/useFormChanged";
import { useUnsavedClose } from "@/components/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { simulatedLabel, useAaSimulatedLabels } from "@/components/useAaSimulatedLabels";
import { useDisplayZone } from "@/components/useDisplayZone";
import { formatDate, formatInstant, type DateLocale } from "@/lib/dates";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { accountingYears } from "@/lib/lifecycle";
import {
  canToggleShown,
  errorKey,
  fxReading,
  missingCodes,
  moneyBody,
  newLineBody,
  seesMargin,
  type Line,
  type MoneyKind,
  type Supplier,
  type TripLines,
} from "@/lib/ledger";
import { moneyLang } from "@/lib/money";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "6px 8px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
  minWidth: 0,
};
const TONE = { planning: "neutral", requested: "info", confirmed: "success", cancelled: "danger" } as const;
const AA_TONE: Record<string, "neutral" | "info" | "success" | "warning" | "danger"> = {
  pending: "warning",
  quoted: "info",
  held: "info",
  on_request: "warning",
  sold_out: "danger",
  declined: "danger",
  expired: "neutral",
  released: "neutral",
  not_served: "danger",
  failed: "danger",
};

/** The actions cell is one component for the life of the page: a new cell function on each render would make React build
 *  the row's money form again, which took the focus away after every character typed in it (AA-1238). */
const LineActionsContext = createContext<(line: Line) => React.ReactNode>(() => null);
function LineActionsCell({ row }: CellContext<Line, unknown>) {
  return <span style={{ whiteSpace: "nowrap" }}>{useContext(LineActionsContext)(row.original)}</span>;
}

/** AA-1238: the money form of one line shows something else than when it opened (all empty = the line's stored money). */
function moneyTyped(line: Line | undefined, money: Partial<Record<MoneyKind, string>>, currencyChanged: boolean): boolean {
  if (!line) return false;
  return currencyChanged || Object.entries(money).some(([kind, value]) => value !== (line.money?.[kind as MoneyKind]?.amount ?? ""));
}

export function LinesPanel({
  tripId,
  view,
  suppliers,
  role,
  lang,
  locale,
  timeZone,
  closed: closedProp = false,
}: {
  tripId: string;
  view: TripLines;
  suppliers: Supplier[];
  role: string;
  lang: Lang;
  locale: DateLocale;
  /** AA-1357: the agency timezone (the supplier's due time on an AA line); AA-1355: none = the browser's zone. */
  timeZone?: string | null;
  /** AA-957 S262 round 3: the trip is cancelled or being cancelled (the page's closed state wins once the run ends). */
  closed?: boolean;
}) {
  const router = useRouter();
  // A closed trip books nothing new (C12 §2.7): no AA item, no line, no confirm, no hold; a release and a line's cancel
  // stay (they undo), and money stays editable for a supplier's cancellation fee. The API answers 409 trip_cancelled.
  const closed = useTripClosed(closedProp);
  const updating = useTripUpdating();
  const hydrated = useHydrated();
  const isPhone = useIsPhone();
  const tr = (key: string) => t(lang, key as MessageKey);
  const zone = useDisplayZone(timeZone); // AA-1355: AA's hold times in the agency's zone, else the browser's
  const margin = seesMargin(role);
  const own = suppliers.filter((s) => s.kind === "own");
  const [message, setMessage] = useState<{ tone: "danger" | "success"; text: string } | null>(null);
  const simulated = useAaSimulatedLabels(view.lines.map((l) => l.aa?.tour_source_id)); // AA-1471: no label is stored on a line
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addingAa, setAddingAa] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [money, setMoney] = useState<Partial<Record<MoneyKind, string>>>({});
  const [currency, setCurrency] = useState(view.base_currency);
  // AA-1219: the sell price currency is one of the enabled currencies (kit CurrencySelect); null = the line's own
  const [sellCurrency, setSellCurrency] = useState<string | null>(null);
  const defaultSell = defaultCurrency(useEnabledCurrencies(), { preferred: view.base_currency }) || "USD";
  const sellOf = (line: Line) => sellCurrency ?? line.money?.sell?.currency ?? defaultSell;
  const editedLine = view.lines.find((l) => l.booking_line_id === editing);
  const sellChanged = sellCurrency !== null && editedLine !== undefined && sellCurrency !== (editedLine.money?.sell?.currency ?? defaultSell);
  // AA-1238: a line's money form and the "add a line" form may be open together; each asks for itself, one leave once.
  const moneyClose = useUnsavedClose(moneyTyped(editedLine, money, currency !== view.base_currency || sellChanged), { saving: busy });
  const addTyped = useFormChanged();
  const addClose = useUnsavedClose(addTyped.changed, { saving: busy });
  const [requesting, setRequesting] = useState(false);
  const [confNo, setConfNo] = useState<Record<string, string>>({});
  const requestable = view.lines.some((l) => l.supplier_kind === "agency" && (l.status === "planning" || l.status === "requested"));

  function refusal(detail: string, body: unknown): string {
    if (detail === "trip_cancelled") return tr("ledger.closed"); // S262 round 3: the page was out of date
    if (aaErrorKey(detail) !== "ledger.error.other") return tr(aaErrorKey(detail));
    // AA-1398: an accounting refusal names the years the API read from the CRM setting.
    const text = fmt(tr(errorKey(detail)), { years: accountingYears(body) });
    if (detail !== "line_incomplete") return text;
    const missing = missingCodes(body).map((m) => tr(`ledger.missing.${m}`));
    return fmt(text, { missing: missing.join(", ") });
  }

  async function run(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown, ok?: (data: unknown) => string | null) {
    setBusy(true);
    setMessage(null);
    const res = await bffSend<unknown>(method, path, body);
    setBusy(false);
    if (!res.ok) {
      setMessage({ tone: "danger", text: refusal(res.detail, res.body) });
      return false;
    }
    const note = ok?.(res.data) ?? null;
    if (note) setMessage({ tone: "success", text: note });
    router.refresh();
    return true;
  }

  /** AA-1147: "Deadline and supplier" (LineServiceEdit) sends only what changed. */
  const locked = !hydrated || busy;
  const patchLine = (lineId: string, body: Record<string, unknown>) => run("PATCH", `lines/${lineId}`, body);

  // onSubmit, not `action`: React empties the fields after an action, a refused one too.
  async function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = newLineBody(new FormData(event.currentTarget)); // AA-1144 category, AA-1147 supplier optional, deadline, fold into the tour price
    if (await run("POST", `trips/${tripId}/lines`, body)) setAdding(false);
  }

  /** Opens the money form of one line (null closes it) on that line's own money: nothing typed for another line stays,
   *  or Save would write it here. */
  function showMoney(lineId: string | null) {
    setMoney({});
    setCurrency(view.base_currency);
    setSellCurrency(null);
    setEditing(lineId);
  }
  const toggleMoney = (lineId: string) => moneyClose.ifClean(() => showMoney(editing === lineId ? null : lineId));

  async function saveMoney(line: Line) {
    const body = moneyBody(money, currency, sellOf(line));
    if (!body) {
      setMessage({ tone: "danger", text: tr("ledger.error.money") });
      return;
    }
    if (await run("PUT", `lines/${line.booking_line_id}/money`, body)) showMoney(null);
  }

  const confirmNote = (data: unknown) =>
    (data as { owner_task?: unknown } | null)?.owner_task ? tr("ledger.ownerTask") : tr("ledger.confirmed");

  function aaStatus(line: Line) {
    const aa = line.aa;
    if (!aa) return null;
    // S262: a cancelled line shows no "Confirmed by AA" next to its Cancelled badge; the result sentence says why.
    const key = aaBadgeKey(aa, line.status);
    return (
      <span style={{ display: "grid", gap: 2, marginTop: 4 }} data-testid="aa-status">
        {key && <Badge tone={aa.pending ? "warning" : (AA_TONE[aa.sub_status ?? ""] ?? "neutral")}>{tr(key)}</Badge>}
        {aa.pending && <span style={{ color: K.muted, fontSize: 11.5 }}>{tr(`aa.ask.${aa.pending.kind}`)}</span>}
        <AaSupplierNote aa={aa} tr={tr} locale={locale} timeZone={zone} />
        {isRetrying(aa) && aa.pending && (
          <span style={{ color: K.muted, fontSize: 11.5 }} data-testid="aa-retrying">
            {fmt(tr("aa.retrying"), { at: formatDate(aa.pending.next_attempt_at.slice(0, 10), locale), n: aa.pending.attempts })}
          </span>
        )}
        {aa.result_code && !aa.pending && (
          <span style={{ color: K.muted, fontSize: 11.5 }} data-testid="aa-result" data-code={aa.result_code}>
            {tr(aaResultKey(aa.result_code))}
          </span>
        )}
      </span>
    );
  }

  function aaDetails(line: Line) {
    const aa = line.aa;
    if (!aa) return null;
    const pax = aa.pax ?? {};
    return (
      <span style={{ display: "grid", gap: 2, color: K.muted, fontSize: 11.5 }}>
        <AaSimulatedPill label={simulatedLabel(simulated, aa.tour_source_id)} />
        <span>{fmt(tr("aa.pax"), { adults: pax.adult ?? 0, children: pax.child ?? 0 })}</span>
        {/* AA-1456: the price option the agency picked (by its short code; AA's default when none) */}
        {aa.price_option_ref && (
          <span data-testid="aa-price-option-picked">{fmt(tr("aa.option.picked"), { code: priceOptionCode(aa.price_option_ref) })}</span>
        )}
        {aa.hold_expires_at && aa.sub_status === "held" && (
          <span>{fmt(tr("aa.heldUntil"), { date: formatInstant(aa.hold_expires_at, locale, zone) })}</span>
        )}
        {aa.no_longer_offered && <Badge tone="danger">{tr("aa.noLongerOffered")}</Badge>}
        {/* AA-1466: AA no longer offers the picked price: the prices it offers now and how to pick one */}
        <AaRepickNote aa={aa} tr={tr} />
        {line.status === "confirmed" && <span data-testid="aa-shown-hint">{tr("ledger.aaShownHint")}</span>}
      </span>
    );
  }

  function amount(line: Line, kind: MoneyKind) {
    const m = line.money?.[kind];
    if (!m) return "—";
    return formatMoney(m.amount, m.currency, moneyLang(locale));
  }

  function fxCell(line: Line) {
    const m = line.money?.sell ?? line.money?.cost ?? null;
    const reading = fxReading(m);
    if (!m?.fx || !reading) return "—";
    return (
      <span style={{ display: "grid", gap: 2 }}>
        <span>{reading}</span>
        <span style={{ color: K.muted, fontSize: 11.5 }}>
          @ {formatDate(m.fx.rate_date, locale)}
          {m.fx.stale_days > 0 ? ` · ${plural(lang, "ledger.stale", m.fx.stale_days)}` : ""}
        </span>
        {m.fx.attribution && (
          <a href={m.fx.attribution.url} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>
            {m.fx.attribution.text}
          </a>
        )}
      </span>
    );
  }

  function supplierCell(line: Line) {
    return (
      <>
        {line.supplier_name ?? tr("agencyItem.handledByAgency")}
        {line.read_only && <div style={{ color: K.muted, fontSize: 11.5 }}>{tr("ledger.aaReadOnly")}</div>}
        {line.due_at && (
          <div style={{ color: K.muted, fontSize: 11.5 }} data-testid="ledger-line-due">
            {tr("agencyItem.due").replace("{date}", formatDate(line.due_at.slice(0, 10), locale))}
          </div>
        )}
        {line.bundled && <div style={{ color: K.muted, fontSize: 11.5 }}>{tr("agencyItem.bundledBadge")}</div>}
      </>
    );
  }

  function statusCell(line: Line) {
    return (
      <>
        <Badge tone={TONE[line.status]}>{tr(`ledger.status.${line.status}`)}</Badge>
        {aaStatus(line)}
        {line.status === "requested" && line.requested_at && (
          <div style={{ marginTop: 4, fontSize: 11.5, color: K.muted }} data-testid="line-requested">
            {fmt(tr("requests.requestedOn"), { date: formatDate(line.requested_at.slice(0, 10), locale) })}
          </div>
        )}
        {line.supplier_thread?.replied && line.status !== "cancelled" && (
          <div style={{ marginTop: 4 }} data-testid="line-supplier-replied">
            <Badge tone="info">{tr("requests.replied")}</Badge>
          </div>
        )}
        {line.commission && (
          // AA-957: the commission follow-up of an agency line (owner / agent; A-12 acts on it). S262 round 3: while the
          // cancel run's answer waits for the server view, no stale "Expected" (the run may cancel the commission).
          <div style={{ marginTop: 4, fontSize: 11.5 }} data-testid="line-commission" data-status={updating ? "updating" : line.commission.status}>
            <Link href="/commissions" style={{ color: line.commission.overdue && !updating ? K.danger : K.muted }}>
              {tr("commission.onLine")}: {updating ? tr("trip.updating") : tr(`commission.status.${line.commission.status}`)}
            </Link>
          </div>
        )}
        {line.money?.cancellation_cost && (
          <div style={{ marginTop: 4, fontSize: 11.5, color: K.muted }} data-testid="line-cancellation-fee">
            {fmt(tr("ledger.cancellationFee"), { amount: formatMoney(line.money.cancellation_cost.amount, line.money.cancellation_cost.currency, moneyLang(locale)) })}
          </div>
        )}
      </>
    );
  }

  function sellCell(line: Line) {
    return (
      <>
        {line.money ? amount(line, "sell") : "—"}
        {line.aa?.below_from_price && (
          <div style={{ marginTop: 4 }} data-testid="aa-below-from">
            <Badge tone="warning">{tr("aa.belowFrom")}</Badge>
          </div>
        )}
      </>
    );
  }

  /** The phone card's label / value rows (the status first: what happened to the line is what the agent looks for). */
  function cardRows(line: Line): [string, React.ReactNode][] {
    const rows: [string, React.ReactNode][] = [
      ["status", statusCell(line)],
      ["day", line.service_from ? formatDate(line.service_from, locale) : "—"],
      ["supplier", supplierCell(line)],
      ["conf", line.confirmation_no ?? "—"],
    ];
    if (margin) rows.push(["cost", amount(line, "cost")]);
    rows.push(["sell", sellCell(line)], ["fx", fxCell(line)], ["collect", tr(`ledger.collect.${line.collect}`)]);
    return rows;
  }

  /** AA-1086: shown to the trip's travellers (the portal, the released voucher) or hidden, with the switch. */
  function shown(line: Line) {
    if (!canToggleShown(line, closed)) return null;
    const on = line.visible_to_travelers;
    return (
      <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", alignItems: "center" }} data-testid="line-shown" data-shown={on ? "yes" : "no"}>
        <span style={{ fontSize: 11.5, color: K.muted }}>{tr(on ? "ledger.shown" : "ledger.hidden")}</span>
        <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => run("PATCH", `lines/${line.booking_line_id}`, { visible_to_travelers: !on })}>
          {tr(on ? "ledger.hide" : "ledger.show")}
        </Button>
      </span>
    );
  }

  function actions(line: Line) {
    return (
      <>
        {shown(line)}{" "}
        <LineServiceEdit
          line={line}
          suppliers={own}
          closed={closed}
          disabled={locked}
          locale={locale}
          tr={tr}
          onSave={patchLine}
        />{" "}
        {allowedAaActions(line.aa?.actions ?? [], role).filter((action) => !closed || action === "release").map((action: AaAction) => (
          <Button
            key={action}
            size="sm"
            variant={action === "confirm" || action === "hold" ? "primary" : "ghost"}
            disabled={!hydrated || busy}
            onClick={() => run("POST", `lines/${line.booking_line_id}/aa/${action}`, undefined, () => tr("aa.asked"))}
          >
            {tr(`aa.action.${action}`)}
          </Button>
        ))}
        {!line.read_only && line.status === "planning" && !closed && (
          <Button size="sm" variant="primary" disabled={!hydrated || busy} onClick={() => run("POST", `lines/${line.booking_line_id}/confirm`, undefined, confirmNote)}>
            {tr("ledger.confirm")}
          </Button>
        )}{" "}
        {!line.read_only && line.status === "requested" && !closed && (
          <span style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", alignItems: "center" }} data-testid="line-record-confirmation">
            <input
              style={{ ...field, width: 140 }}
              aria-label={tr("requests.confirmNo")}
              placeholder={tr("requests.confirmNo")}
              maxLength={80}
              value={confNo[line.booking_line_id] ?? ""}
              onChange={(e) => setConfNo({ ...confNo, [line.booking_line_id]: e.target.value })}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={!hydrated || busy || !(confNo[line.booking_line_id] ?? "").trim()}
              onClick={() => run("POST", `lines/${line.booking_line_id}/confirm`, { confirmation_no: (confNo[line.booking_line_id] ?? "").trim() }, confirmNote)}
            >
              {tr("requests.record")}
            </Button>
            <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => run("POST", `lines/${line.booking_line_id}/back-to-planning`)}>
              {tr("requests.back")}
            </Button>
          </span>
        )}{" "}
        {!line.read_only && margin && line.status !== "cancelled" && (
          <Button size="sm" disabled={!hydrated || busy} onClick={() => toggleMoney(line.booking_line_id)}>
            {tr("ledger.editMoney")}
          </Button>
        )}{" "}
        {!line.read_only && line.status !== "cancelled" && (
          <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => run("POST", `lines/${line.booking_line_id}/cancel`)}>
            {tr("ledger.cancel")}
          </Button>
        )}{" "}
        {!line.read_only && line.status === "planning" && role !== "assistant" && (
          <Button size="sm" variant="danger" disabled={!hydrated || busy} onClick={() => run("DELETE", `lines/${line.booking_line_id}`)}>
            {tr("ledger.delete")}
          </Button>
        )}
        {editing === line.booking_line_id && (
          <div style={{ display: "grid", gap: 6, marginTop: 8, maxWidth: 260, width: "100%" }} data-testid="ledger-money-form">
            {(["cost", "sell", "commission_expected"] as const).map((kind) => (
              <label key={kind} style={{ display: "grid", gap: 2, fontSize: 12 }}>
                {tr(`ledger.money.${kind}`)}
                <input
                  style={field}
                  inputMode="decimal"
                  value={money[kind] ?? line.money?.[kind]?.amount ?? ""}
                  onChange={(e) => setMoney({ ...money, [kind]: e.target.value })}
                />
              </label>
            ))}
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("ledger.currency")}
              <input style={field} maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
            </label>
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("ledger.sellCurrency")}
              {/* AA-1219: what the client pays is in an enabled currency; a stored other one stays shown, marked */}
              <CurrencySelect
                style={field}
                value={sellOf(line)}
                onChange={(e) => setSellCurrency(e.target.value)}
              />
            </label>
            <Button size="sm" variant="primary" disabled={!hydrated || busy} onClick={() => saveMoney(line)}>
              {tr("ledger.save")}
            </Button>
          </div>
        )}
      </>
    );
  }

  /** The desktop columns (the phone shows a card per line instead, below). */
  const desktopColumns: ColumnDef<Line, unknown>[] = [
    { id: "day", header: tr("ledger.col.day"), accessorFn: (l) => l.service_from ?? "", cell: ({ row }) => (row.original.service_from ? formatDate(row.original.service_from, locale) : "—") },
    {
      id: "item",
      header: tr("ledger.col.item"),
      accessorFn: (l) => l.title,
      cell: ({ row }) => (
        <>
          {row.original.title}
          {aaDetails(row.original)}
        </>
      ),
    },
    { id: "supplier", header: tr("ledger.col.supplier"), accessorFn: (l) => l.supplier_name ?? tr("agencyItem.handledByAgency"), cell: ({ row }) => supplierCell(row.original) },
    { id: "conf", header: tr("ledger.col.conf"), accessorFn: (l) => l.confirmation_no ?? "—" },
    { id: "status", header: tr("ledger.col.status"), accessorFn: (l) => l.status, cell: ({ row }) => statusCell(row.original) },
    ...(margin
      ? [{ id: "cost", header: tr("ledger.col.cost"), enableSorting: false, cell: ({ row }) => amount(row.original, "cost") } as ColumnDef<Line, unknown>]
      : []),
    { id: "sell", header: tr("ledger.col.sell"), enableSorting: false, cell: ({ row }) => sellCell(row.original) },
    { id: "fx", header: tr("ledger.col.fx"), enableSorting: false, cell: ({ row }) => fxCell(row.original) },
    { id: "collect", header: tr("ledger.col.collect"), accessorFn: (l) => tr(`ledger.collect.${l.collect}`) },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      meta: { hideLabelOnCard: true },
      cell: LineActionsCell,
    },
  ];

  return (
    <Panel title={tr("ledger.tab")} testId="trip-bookings">
      <p style={{ margin: "0 0 10px", fontSize: 12.5, color: K.muted }}>
        {fmt(tr("ledger.levelHint"), { level: tr(`ledger.level.${view.booking_validation_level}`) })}
      </p>
      {message && (
        <p role="status" data-testid="ledger-message" style={{ margin: "0 0 10px", fontSize: 13, color: message.tone === "danger" ? K.danger : K.ink }}>
          {message.text}
        </p>
      )}
      {view.lines.length === 0 ? (
        <p style={{ margin: "0 0 10px", fontSize: 13 }}>{tr("ledger.empty")}</p>
      ) : isPhone ? (
        // S262 round 3: a card per line on a phone (the kit's phone card cut, as /payments and /commissions): Status,
        // Cost, Sell and Collect stay in view, with a cancelled line's badge and fee note, never columns cut off.
        <ul data-testid="ledger-cards" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10, minWidth: 0 }}>
          {view.lines.map((line) => (
            <li
              key={line.booking_line_id}
              data-testid={`line-${line.booking_line_id}`}
              data-layout="card"
              data-status={line.status}
              style={{ border: `1px solid ${K.line}`, borderRadius: 10, padding: "10px 12px", display: "grid", gap: 8, minWidth: 0 }}
            >
              <div style={{ display: "grid", gap: 2, minWidth: 0, overflowWrap: "anywhere", fontSize: 13.5, color: K.ink }}>
                <strong>{line.title}</strong>
                {aaDetails(line)}
              </div>
              <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "minmax(72px, max-content) minmax(0, 1fr)", gap: "6px 12px", fontSize: 13 }}>
                {cardRows(line).map(([key, value]) => (
                  <Fragment key={key}>
                    <dt style={{ color: K.muted, fontSize: 12 }}>{tr(`ledger.col.${key}`)}</dt>
                    <dd style={{ margin: 0, minWidth: 0, overflowWrap: "anywhere" }} data-testid={`line-card-${key}`}>
                      {value}
                    </dd>
                  </Fragment>
                ))}
              </dl>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", minWidth: 0 }}>{actions(line)}</div>
            </li>
          ))}
        </ul>
      ) : (
        // AA-1008 (S6f): the desktop list is the kit DataTable (no raw <table> in page code); each row keeps its
        // `line-<id>` test id (rowTestId), which the unit tests and the E2E scenarios read.
        <div data-testid="ledger-lines" style={{ minWidth: 0 }}>
          <LineActionsContext.Provider value={actions}>
            <DataTable<Line>
              data={view.lines}
              columns={desktopColumns}
              tableId="crm-trip-ledger"
              getRowId={(line) => line.booking_line_id}
              rowTestId={(line) => `line-${line.booking_line_id}`}
              searchable={false}
              compact
              paginate={false}
              tableMinWidth={760}
            />
          </LineActionsContext.Provider>
        </div>
      )}
      {closed ? (
        <p data-testid="ledger-closed" style={{ margin: "12px 0 0", fontSize: 12.5, color: K.muted }}>
          {tr("ledger.closed")}
        </p>
      ) : (
      <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
        {addingAa ? (
          <AaItemForm tripId={tripId} baseCurrency={view.base_currency} canSell={margin} lang={lang} locale={locale} onClose={() => setAddingAa(false)} />
        ) : (
          !adding && (
            <div>
              <Button size="sm" disabled={!hydrated} onClick={() => setAddingAa(true)}>
                {tr("aa.add.open")}
              </Button>
            </div>
          )
        )}
        {!addingAa && !adding && requestable && (
          requesting ? (
            <SupplierRequestsPanel tripId={tripId} lang={lang} onClose={() => setRequesting(false)} />
          ) : (
            <div>
              <Button size="sm" disabled={!hydrated} onClick={() => setRequesting(true)}>
                {tr("requests.open")}
              </Button>
            </div>
          )
        )}
        {addingAa ? null : !adding ? (
          <div>
            <Button size="sm" disabled={!hydrated} onClick={() => setAdding(true)}>
              {tr("ledger.add")}
            </Button>
          </div>
        ) : (
          <form {...addTyped.formProps} onSubmit={add} style={{ display: "grid", gap: 8, maxWidth: 520 }} data-testid="ledger-add-form">
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("agencyItem.supplierOptional")}
              <select name="agency_supplier_id" style={field} defaultValue="" data-testid="ledger-add-supplier">
                <option value="">{tr("agencyItem.handledByAgency")}</option>
                {own.map((s) => (
                  <option key={s.agency_supplier_id} value={s.agency_supplier_id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("agencyItem.category")}
              <select name="category" style={field} defaultValue="flight" data-testid="ledger-add-category">
                {AGENCY_ITEM_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {tr(`agencyItem.category.${c}`)}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("ledger.col.item")}
              <input name="title" style={field} required maxLength={200} />
            </label>
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("ledger.col.conf")}
              <input name="confirmation_no" style={field} maxLength={80} />
            </label>
            <DateInput locale={locale} name="service_from" label={tr("ledger.from")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
            <DateInput locale={locale} name="service_to" label={tr("ledger.to")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
            <DateInput locale={locale} name="due_on" label={tr("agencyItem.dueAt")} help={tr("agencyItem.dueHint")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
            <label style={{ display: "flex", gap: 6, alignItems: "flex-start", fontSize: 12 }} title={tr("agencyItem.bundledHint")}>
              <input type="checkbox" name="bundled" data-testid="ledger-add-bundled" />
              <span>
                {tr("agencyItem.bundled")}
                <span style={{ display: "block", color: K.muted, fontSize: 11.5 }}>{tr("agencyItem.bundledHint")}</span>
              </span>
            </label>
            <label style={{ display: "grid", gap: 2, fontSize: 12 }}>
              {tr("ledger.col.collect")}
              <select name="collect" style={field} defaultValue="agency">
                <option value="agency">{tr("ledger.collect.agency")}</option>
                <option value="on_arrival">{tr("ledger.collect.on_arrival")}</option>
              </select>
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <Button type="submit" size="sm" variant="primary" disabled={!hydrated || busy}>
                {tr("ledger.save")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => addClose.ifClean(() => setAdding(false))}>
                {tr("ledger.close")}
              </Button>
            </div>
          </form>
        )}
      </div>
      )}
      {moneyClose.unsavedDialog}
      {addClose.unsavedDialog}
    </Panel>
  );
}
