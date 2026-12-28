// web/lib/invoices.ts
// AA-952 (card CRM-23 slice 2) — the shapes of the invoice API (GET /crm/v1/trips/{id}/invoices, /invoices,
// /invoices/{id}, /settings/invoices) and the pure helpers the trip's Invoices card, A-10 Payments and Settings >
// Payments use: refusal wording, status tones, the typed-lines body, who may bill. Amounts are the client's sell
// amounts (no margin key ever comes back). Slice 3: payments against an invoice, refund requests (approve per the
// role matrix), the agency's own payment methods (GET /crm/v1/settings/payment-methods). Slice 4: the client's "I have
// paid" claim (payment_claimed, "Not received" -> POST /invoices/{id}/reject-claim), the pay window of a deposit that
// holds AA places, Booking's one hold extension, the re-hold of a late deposit (paid or paid_unfulfillable).

import { amountOf } from "./proposals";

export type InvoiceKind = "deposit" | "instalment" | "balance" | "service_fee" | "adjustment" | "cancellation_fee";
export type InvoiceStatus = "draft" | "open" | "payment_claimed" | "paid" | "paid_unfulfillable" | "void" | "expired";
export type InvoiceAction = "edit" | "issue" | "void" | "record_payment" | "reject_claim";
/** Slice 4: the pay window (derived from the AA hold a deposit pays for). */
export type PayWindowState = "open" | "claimed" | "settling" | "expired" | "paid" | "closed";
export interface PayWindow {
  state: PayWindowState;
  /** The AA hold's expiry (ISO date-time), when the invoice pays for one. */
  until: string | null;
}
/** Slice 4: the money of a late deposit waits for the AA places to be held again (code: reheld, hold_live, or why not). */
export interface Rehold {
  requested_at: string;
  code: string | null;
}

export interface InvoiceLine {
  line_id: string;
  position: number;
  kind: "charge" | "included";
  source: string;
  description: string;
  quantity: string | null;
  unit_amount: string | null;
  amount: string | null;
}

export interface Payment {
  payment_id: string;
  entry_kind: "payment" | "refund";
  amount: string;
  currency: string;
  method: "bank_transfer" | "cash" | "card_offline" | "other";
  received_on: string;
  provider: string;
  reference: string | null;
  refund_of: string | null;
  /** A payment: what can still be asked back. */
  refundable_amount?: string;
}

export type RefundStatus = "proposed" | "approved" | "rejected" | "executed";

export interface RefundRequest {
  refund_id: string;
  invoice_id: string;
  payment_id: string;
  amount: string;
  currency: string;
  reason: string;
  status: RefundStatus;
  requested_by: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  executed_at: string | null;
  /** The A-10 list adds where it belongs. */
  trip_id?: string;
  trip_title?: string;
  /** AA-1334: the trip lead, so a decision names the client (null: the name could not be read). */
  client_name?: string | null;
  invoice_number?: string | null;
}

export interface PaymentAccount {
  account_id: string;
  provider: "manual" | "stripe" | "vn_gateway";
  status: "active" | "disconnected";
  display_name: string;
  instructions: string | null;
}

export interface PaymentMethodsView {
  accounts: PaymentAccount[];
  /** AA-1116: on_plan false = the provider needs a CRM feature the agency's plan lacks (Stripe: stripe_connect). */
  providers: { provider: string; available: boolean; on_plan?: boolean }[];
}

/** AA-1116: the badge of a provider on Settings > How clients pay: off the plan first, then whether it exists yet. */
export function providerBadge(p: { available: boolean; on_plan?: boolean }): "methods.notOnPlan" | "methods.available" | "methods.notYet" {
  if (p.on_plan === false) return "methods.notOnPlan";
  return p.available ? "methods.available" : "methods.notYet";
}

export const REFUND_TONE: Record<RefundStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  proposed: "warning",
  approved: "info",
  rejected: "neutral",
  executed: "success",
};

export interface Invoice {
  invoice_id: string;
  trip_id: string;
  kind: InvoiceKind;
  status: InvoiceStatus;
  number: string | null;
  schedule_id: string | null;
  proposal_id: string | null;
  currency: string;
  subtotal_amount: string;
  tax_amount: string;
  total_amount: string;
  tax_rate: string;
  tax_label: string;
  tax_inclusive: boolean;
  memo: string | null;
  due_on: string | null;
  issue_date: string | null;
  issued_at: string | null;
  paid_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_at: string;
  actions: InvoiceAction[];
  lines?: InvoiceLine[];
  /** Slice 3 (payments): what is still owed, what was paid / refunded, the payments and the refund requests. */
  balance_amount?: string;
  paid_amount?: string;
  refunded_amount?: string;
  payments?: Payment[];
  refund_requests?: RefundRequest[];
  /** Slice 4 (claim, extension, re-hold). */
  pay_window?: PayWindow;
  claimed_at?: string | null;
  hold_extended_at?: string | null;
  hold_extend_code?: string | null;
  rehold?: Rehold | null;
}

export interface Receivable {
  invoice_id: string;
  trip_id: string;
  trip_title: string;
  kind: InvoiceKind;
  status: InvoiceStatus;
  number: string | null;
  currency: string;
  total_amount: string;
  due_on: string | null;
  issue_date: string | null;
  paid_at: string | null;
  overdue: boolean;
  balance_amount?: string;
  pay_window?: PayWindow;
  claimed_at?: string | null;
  rehold?: Rehold | null;
}

export interface ReceivablesView {
  today: string;
  /** The agency timezone (IANA name): the claim note's deadline is printed in it (S261 F2). */
  timezone?: string;
  status: InvoiceStatus | null;
  invoices: Receivable[];
  /** AA-1334 (absent from an API older than it): the bucket listed, every aging bucket, invoices per status. */
  bucket?: string | null;
  aging?: AgingBucket[];
  counts?: Partial<Record<InvoiceStatus | "unpaid", number>>;
  truncated?: boolean;
}

/** AA-1334: unpaid invoices by days late; the days come from the platform setting, never from this page. */
export interface AgingBucket {
  key: string;
  from_day: number;
  to_day: number | null;
  count: number;
  totals: { currency: string; amount: string }[];
}

/** What the open list still owes per currency: one bucket's totals, or every bucket's added up. Two currencies are never added. */
export function owedTotals(aging: readonly AgingBucket[], bucket: string | null): { currency: string; amount: string }[] {
  const sums = new Map<string, number>();
  for (const b of aging) {
    if (bucket !== null && b.key !== bucket) continue;
    for (const x of b.totals) sums.set(x.currency, (sums.get(x.currency) ?? 0) + Math.round(Number(x.amount) * 100));
  }
  return [...sums].map(([currency, cents]) => ({ currency, amount: (cents / 100).toFixed(2) })).sort((a, b) => a.currency.localeCompare(b.currency));
}

export interface InvoiceSettings {
  invoice_prefix: string;
  invoice_tax_label: string;
  invoice_tax_rate: string;
  invoice_tax_inclusive: boolean;
  invoice_due_days: number;
  service_fee_enabled: boolean;
}

export const STATUSES: readonly InvoiceStatus[] = ["draft", "open", "payment_claimed", "paid", "paid_unfulfillable", "void", "expired"];
export const STATUS_TONE: Record<InvoiceStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  draft: "neutral",
  open: "info",
  payment_claimed: "warning",
  paid: "success",
  paid_unfulfillable: "danger",
  void: "neutral",
  expired: "warning",
};

const ERRORS = new Set([
  "invoice_exists",
  "invoice_not_draft",
  "invoice_not_voidable",
  "invoice_has_payments",
  "invoice_empty",
  "schedule_not_due",
  "proposal_not_accepted",
  "schedule_invoice_fixed",
  "service_fee_disabled",
  "invalid_lines",
  "invalid_quantity",
  "invalid_unit_amount",
  "invalid_amount",
  "invalid_currency",
  "invalid_invoice_prefix",
  "invalid_tax_rate",
  "role_forbidden",
  "invoice_not_payable",
  "amount_above_balance",
  "amount_above_refundable",
  "received_in_future",
  "invalid_method",
  "payment_not_found",
  "payment_without_invoice",
  "refund_not_proposed",
  "refund_not_approved",
  "above_threshold",
  "refund_self_approval",
  "refund_pending",
  "provider_not_available",
  "invoice_claimed",
  "invoice_not_claimed",
  "invoice_settling",
  "trip_cancelled",
]);

/** The i18n key of an invoice refusal (invoice.error.<code>, else a generic one). */
export function invoiceErrorKey(code: string): string {
  return ERRORS.has(code) ? `invoice.error.${code}` : "invoice.error.other";
}

/** Owner and agent bill (create, issue, void, record a payment); the assistant reads (the API decides). */
export function canBill(role: string): boolean {
  return role === "owner" || role === "agent";
}

/** The schedule rows still waiting for an invoice: due, and no live (non-void) invoice names them. */
export function uninvoicedRows<T extends { schedule_id: string; status: string }>(rows: T[], invoices: Invoice[]): T[] {
  const taken = new Set(invoices.filter((i) => i.status !== "void" && i.schedule_id).map((i) => i.schedule_id));
  return rows.filter((r) => r.status === "due" && !taken.has(r.schedule_id));
}

export interface LineDraft {
  description: string;
  quantity: string;
  unitAmount: string;
}

/** Typed charge lines -> the API body, or the i18n key of the first problem (blank rows are skipped). */
export function linesBody(
  rows: LineDraft[],
): { ok: true; lines: { description: string; quantity: string; unit_amount: string }[] } | { ok: false; key: string } {
  const lines = [];
  for (const row of rows) {
    const description = row.description.trim();
    if (!description && !row.unitAmount.trim()) continue;
    if (!description) return { ok: false, key: "invoice.error.description" };
    const quantity = row.quantity.trim() === "" ? "1" : amountOf(row.quantity);
    const unit = amountOf(row.unitAmount);
    if (!quantity) return { ok: false, key: "invoice.error.invalid_quantity" };
    if (!unit) return { ok: false, key: "invoice.error.invalid_unit_amount" };
    lines.push({ description, quantity, unit_amount: unit });
  }
  if (lines.length === 0) return { ok: false, key: "invoice.error.invalid_lines" };
  return { ok: true, lines };
}

/** Open the printable document (the API's escaped HTML with its own CSP) in a new tab to print or save as PDF. */
export function openDocument(html: string): void {
  if (typeof window === "undefined") return;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  window.open(url, "_blank", "noopener");
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The approval limit an ``above_threshold`` refusal carries (``limit``, ``limit_currency``; AA-1096 S280), or null. */
export function thresholdLimit(body: unknown): { amount: string; currency: string } | null {
  const b = body as { limit?: unknown; limit_currency?: unknown } | null | undefined;
  return b && typeof b.limit === "string" && typeof b.limit_currency === "string" && /^[A-Z]{3}$/.test(b.limit_currency)
    ? { amount: b.limit, currency: b.limit_currency }
    : null;
}

/** Owner and agent may approve a refund (an agent only up to the agency threshold: the API says above_threshold). */
export function canDecideRefund(role: string): boolean {
  return role === "owner" || role === "agent";
}

/** A refund request's next step for this member: decide (proposed), execute (approved), or nothing. */
export function refundStep(r: RefundRequest, role: string): "decide" | "execute" | null {
  if (!canDecideRefund(role)) return null;
  if (r.status === "proposed") return "decide";
  if (r.status === "approved") return "execute";
  return null;
}

/** Slice 4: the one line an agency invoice row adds about the claim / hold (the i18n key and its values), or null. */
export function claimNote(i: { status: InvoiceStatus; pay_window?: PayWindow; rehold?: Rehold | null }): {
  key: string;
  vars: Record<string, string>;
} | null {
  if (i.rehold && (i.status === "open" || i.status === "payment_claimed")) return { key: "invoice.claim.settling", vars: {} };
  if (i.status === "paid_unfulfillable") return { key: "invoice.claim.unfulfillable", vars: { code: i.rehold?.code ?? "" } };
  if (i.status === "payment_claimed") {
    const until = i.pay_window?.until;
    return until ? { key: "invoice.claim.verifyBefore", vars: { until } } : { key: "invoice.claim.verify", vars: {} };
  }
  if (i.status === "open" && i.pay_window?.state === "expired") return { key: "invoice.claim.windowClosed", vars: {} };
  return null;
}
