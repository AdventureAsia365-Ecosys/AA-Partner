// web/lib/finance.ts
// AA-1068 (crm-051) — the types and small helpers of CRM finance: the trip's Money card (GET /trips/{id}/pnl), supplier
// bills, the "Bookings with AA" page (GET /aa-bookings), group departure costs (GET /departures/{ref}/pnl), the profit
// cube (GET /reports/profit) and the Home "today" tiles (GET /reports/agenda). Money is owner / agent only (the API
// refuses the assistant): canSeeMoney decides what a page offers.

export type Dimension = "lead_source" | "sales_partner" | "product" | "travel_month" | "owner_member";
export const DIMENSIONS: readonly Dimension[] = ["lead_source", "product", "travel_month", "owner_member", "sales_partner"];

export function canSeeMoney(role: string): boolean {
  return role === "owner" || role === "agent";
}

export function isDimension(value: unknown): value is Dimension {
  return typeof value === "string" && (DIMENSIONS as readonly string[]).includes(value);
}

export interface TripPnl {
  trip_id: string;
  base_currency: string;
  pax: number;
  revenue: { sales_base: string; service_fees_base: string; cancellation_fees_base: string; cancellation_charged: boolean; refunds_base: string; total_base: string };
  costs: {
    aa_quoted_base: string;
    aa_base: string;
    agency_planned_base: string;
    agency_base: string;
    /** Only once a supplier billed a line: actual - planned of the billed lines. */
    variance_base: string | null;
    cancellation_base: string;
    departure_base: string;
    partner_commission_base: string;
    total_base: string;
  };
  commission_income_base: string;
  margin_base: string;
  margin_pct: string | null;
  margin_per_pax_base: string;
  counts: {
    lines_confirmed: number;
    lines_planning: number;
    lines_billed: number;
    lines_other_base: number;
    aa_lines_invoiced: number;
    aa_lines_mismatch: number;
    departure_costs: number;
    revenue_unconverted: number;
  };
  notes: PnlNote[];
  /** AA-1355: the profit the card opens with. Absent from an API older than this web: {@link headlineOf}. */
  headline?: PnlHeadline;
  /** AA-1355: the accepted proposal's total; null without one. */
  agreed?: PnlAgreed | null;
  group_code: string | null;
  departure_refs: string[];
}

/** AA-1355: expected = the agreed price (invoiced so far + not invoiced yet) minus the costs; invoiced = the invoices
 * minus the costs; incomplete = the profit is not known (no margin; a note says what is missing). */
export interface PnlHeadline {
  basis: "expected" | "invoiced" | "incomplete";
  revenue_base: string;
  cost_base: string;
  margin_base: string | null;
  margin_pct: string | null;
  margin_per_pax_base: string | null;
}

export interface PnlAgreed {
  currency: string;
  /** Tax included, in the proposal's currency; open = the payments still to invoice (a voided one is not). */
  total_amount: string;
  open_amount: string;
  /** Net of tax in the base currency; null without an exchange rate. */
  open_base: string | null;
  /** The agreed items not confirmed yet, at their current cost (part of the expected costs). */
  planned_cost_base: string;
}

export function headlineOf(pnl: TripPnl): PnlHeadline {
  return (
    pnl.headline ?? {
      basis: "invoiced",
      revenue_base: pnl.revenue.total_base,
      cost_base: pnl.costs.total_base,
      margin_base: pnl.margin_base,
      margin_pct: pnl.margin_pct,
      margin_per_pax_base: pnl.margin_per_pax_base,
    }
  );
}

export type PnlNote =
  | "lines_planning"
  | "revenue_unconverted"
  | "lines_other_base"
  | "aa_invoice_mismatch"
  | "cancellation_charge"
  | "no_revenue"
  | "agreed_unconverted"
  | "no_costs"
  | "no_agreed_total"
  | "schedule_voided";

export interface SupplierBill {
  supplier_bill_id: string;
  agency_supplier_id: string;
  supplier_name: string;
  number: string;
  bill_date: string;
  status: "recorded" | "paid" | "void";
  paid_on: string | null;
  note: string | null;
  bill_cost: { amount: string; currency: string; amount_base: string; base_currency: string; allocated: string; unallocated: string };
  lines: { booking_line_id: string; line_title: string; trip_id: string; trip_title: string; line_cost: string }[];
}

export interface AaInvoiceRow {
  number: string;
  invoice_kind: "saas" | "settlement";
  status: "issued" | "paid" | "void";
  currency: string;
  b2b_total: string;
  b2b_balance: string;
  issued_on: string;
  due_on: string;
  overdue_days: number;
  overdue: boolean;
  detail_read: boolean;
  bookings: { booking_id: string; b2b_amount: string | null; complete: boolean; lines: { booking_line_id: string; trip_id: string; trip_title: string }[] }[];
}

export interface AaBookingRow {
  booking_line_id: string;
  trip_id: string;
  trip_title: string;
  trip_start_date: string | null;
  title: string;
  status: string;
  aa_sub_status: string | null;
  booking_id: string | null;
  hold_id: string | null;
  service_from: string | null;
  quoted_b2b: { amount: string; currency: string } | null;
  /** The sum of the quotes of the confirmed lines on the same AA booking (null: none, or quotes in two currencies). */
  booking_quoted_b2b: { amount: string; currency: string } | null;
  /** How many confirmed CRM lines share this AA booking; AA invoices (and the mismatch compares) per booking. */
  booking_lines: number;
  invoiced_b2b: { amount: string; currency: string; complete: boolean; invoices: string[] } | null;
  mismatch: boolean;
}

export interface AaBanner {
  level: "warn" | "past_due" | "overdue";
  holds_paused: boolean | null;
  overdue_invoices: number;
  oldest_overdue_days: number;
  overdue_b2b: { amount: string; currency: string }[];
  source: "live" | "cache";
}

export interface AaBookingsView {
  source: "live" | "cache";
  booking_error: string | null;
  refreshed_at: string | null;
  billing_status: { status: "ok" | "warn" | "past_due"; holds_paused: boolean; paid_through: string | null } | null;
  banner: AaBanner | null;
  invoices: AaInvoiceRow[];
  bookings: AaBookingRow[];
  mismatches: number;
}

export interface DepartureCost {
  departure_cost_id: string;
  departure_ref: string;
  agency_supplier_id: string;
  supplier_name: string;
  title: string;
  basis: "per_departure" | "per_pax";
  cost_date: string;
  group_cost: { amount: string; currency: string; amount_base: string; base_currency: string };
}

export interface DeparturePnl {
  departure_ref: string;
  base_currency: string;
  costs: DepartureCost[];
  trips: {
    trip_id: string;
    title: string;
    stage: string;
    start_date: string | null;
    pax: number;
    departure_cost_base: string;
    revenue_base: string;
    total_cost_base: string;
    margin_base: string;
  }[];
  totals: { pax: number; trips: number; departure_cost_base: string; revenue_base: string; trip_cost_base: string; margin_base: string };
  costs_other_base: number;
}

export interface ProfitRow {
  key: string;
  trips: number;
  pax: number;
  revenue_base: string;
  cost_base: string;
  commission_income_base: string;
  margin_base: string;
  margin_pct: string | null;
}

export interface ProfitView {
  dimension: Dimension;
  period: string;
  window: { from: string; to: string };
  base_currency: string;
  rows: ProfitRow[];
  totals: ProfitRow;
  trips_unconverted: number;
  trips_other_base: number;
  truncated: boolean;
}

export interface AgendaView {
  open_proposals: number;
  deposits_due_week: number;
  overdue_instalments: number;
  passport_missing: number;
  passport_days: number;
  aa_overdue_invoices: number | null;
  /** AA-1129: `start_date` is the AA line's service date (the trip's own date only for a group code with no AA line);
   *  `title` the AA tour's title (null for a group code with no AA line). */
  next_departures: { departure_ref: string; title?: string | null; start_date: string | null; trips: number; pax: number; guaranteed: boolean | null }[];
  departure_days: number;
  /** AA-1129: the caller's own work for Home's "Needs you" (absent from an older API). */
  needs_you?: { tasks_overdue: number; tasks_today: number; waiting_on_you: number };
}

/** One line of Home's "Needs you" (AA-1129, S283 audit row 2): a counted message and the page that lists the items. */
export interface NeedsItem {
  key: "home.needs.tasksOverdue" | "home.needs.tasksToday" | "home.needs.waiting" | "home.needs.latePayments";
  n: number;
  href: string;
  tone: "danger" | "warning" | "neutral";
}

/** The "Needs you" lines with something in them, most urgent first: the caller's overdue tasks, late payments (the
 *  agency's), tasks due today, trips waiting on the caller. An older API without `needs_you` gives late payments only. */
export function needsYou(a: AgendaView): NeedsItem[] {
  const n = a.needs_you;
  const items: NeedsItem[] = [
    { key: "home.needs.tasksOverdue", n: n?.tasks_overdue ?? 0, href: "/tasks", tone: "danger" },
    { key: "home.needs.latePayments", n: a.overdue_instalments, href: "/payments", tone: "danger" },
    { key: "home.needs.tasksToday", n: n?.tasks_today ?? 0, href: "/tasks", tone: "warning" },
    { key: "home.needs.waiting", n: n?.waiting_on_you ?? 0, href: "/pipeline?waiting_on=agency", tone: "neutral" },
  ];
  return items.filter((i) => i.n > 0);
}

/** The message key of an API refusal on a finance form (unknown codes fall back to the generic one). */
export function financeErrorKey(detail: string): string {
  const known = [
    "bill_lines_over",
    "duplicate_bill_number",
    "bill_line_invalid",
    "bill_currency_mixed",
    "fx_rate_missing",
    "invalid_bill_date",
    "invalid_lines",
    "aa_supplier_bill",
    "bill_void",
    "invalid_paid_on",
    "invalid_departure_ref",
    "too_many_costs",
    "invalid_cost_date",
    "role_forbidden",
  ];
  return known.includes(detail) ? `finance.error.${detail}` : "finance.error.other";
}

/** The departure page's path (the ref is letters, digits and : _ . - only, so it needs no escaping beyond encoding). */
export function departureHref(ref: string): string {
  return `/departures/${encodeURIComponent(ref)}`;
}

export function profitExportPath(period: string, dimension: Dimension, owner: string | null): string {
  const q = new URLSearchParams({ section: "profit", period, dimension });
  if (owner) q.set("owner", owner);
  return `reports/export?${q.toString()}`;
}

/** A sum of decimal strings (two places), kept as a string for formatMoney. */
export function sumAmounts(values: readonly string[]): string {
  const cents = values.reduce((acc, v) => acc + Math.round(Number(v) * 100), 0);
  return (cents / 100).toFixed(2);
}

/** AA-1334: which AA bookings /aa-bookings lists: the live ones (default), the cancelled ones, or both. */
export type AaBookingFilter = "active" | "cancelled" | "all";
export const AA_BOOKING_FILTERS: readonly AaBookingFilter[] = ["active", "cancelled", "all"];

export function filterAaBookings(rows: readonly AaBookingRow[], filter: AaBookingFilter): AaBookingRow[] {
  return rows.filter((b) => filter === "all" || (b.status === "cancelled") === (filter === "cancelled"));
}

/** What the page says about AA's invoice of a booking (an i18n key). A cancelled booking is never "Not invoiced yet". */
export function aaCheck(b: Pick<AaBookingRow, "status" | "invoiced_b2b" | "mismatch">): { key: string; warn: boolean } {
  if (b.status === "cancelled") {
    return b.invoiced_b2b ? { key: "money.aa.cancelledInvoiced", warn: true } : { key: "money.aa.cancelledNoInvoice", warn: false };
  }
  if (!b.invoiced_b2b) return { key: "aaBookings.notInvoiced", warn: false };
  if (b.mismatch) return { key: "aaBookings.mismatch", warn: true };
  return { key: b.invoiced_b2b.complete ? "aaBookings.match" : "aaBookings.partial", warn: false };
}

/** What the agency still owes AA on issued invoices, per currency (two currencies are never added). */
export function owedToAa(invoices: readonly AaInvoiceRow[]): { open: number; amounts: { currency: string; amount: string }[] } {
  const open = invoices.filter((i) => i.status === "issued" && Number(i.b2b_balance) > 0);
  const currencies = [...new Set(open.map((i) => i.currency))].sort();
  return { open: open.length, amounts: currencies.map((c) => ({ currency: c, amount: sumAmounts(open.filter((i) => i.currency === c).map((i) => i.b2b_balance)) })) };
}
