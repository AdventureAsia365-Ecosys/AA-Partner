"use client";
// web/components/invoices/InvoicesPanel.tsx — the trip's Invoices card (card CRM-23 slice 2; design v3 M7, R27,
// A-03 Payments): the trip's invoices with their status, total and due date; "Create invoice" for a due schedule row
// of the accepted proposal (it bills that row, tax included); a typed invoice (adjustment, or a service fee when the
// agency turned them on) with its own lines; Issue (the agency's next number), Void (with a reason) and the
// printable document (a new tab: print or save as PDF); slice 3: each issued invoice's money (InvoiceMoney: payments,
// refunds, refund requests); slice 4: the client's "I have paid" (verify before the AA hold's new expiry, "Not
// received"), a late deposit being re-held, a paid-but-unfulfillable one. Owner and agent bill; the assistant reads.
// Every refusal is worded from its code (lib/invoices.ts). Buttons wait for hydration (the page is a full server render).
// S262 (AA-957 live): on a cancelled trip no new invoice is offered (from a schedule row or typed) and no draft issued;
// a kept invoice can still record what the client paid, be voided, and its payments refunded. S262 round 3: in the
// moment between the cancel run's answer and the server refresh (TripClosed "updating") the invoices are read-only
// (no Void, Record payment or refund step on an invoice the run is voiding), with a short note.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Checkbox, CurrencySelect, Field, Input, K, Select, Textarea, useEnabledCurrencies, useHydrated, formatMoney } from "@/app/_kit";
import { defaultCurrency } from "@/app/_kit/core/currency";
import { InvoiceMoney } from "@/components/invoices/InvoiceMoney";
import { useTripClosed, useTripUpdating } from "@/components/pipeline/TripClosed";
import { Panel } from "@/components/PageTitle";
import { Refusal } from "@/components/Refusal";
import { useConfirm } from "@/components/useConfirm";
import { useUnsavedClose } from "@/components/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { formatDate, formatInstant, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  canBill,
  claimNote,
  invoiceErrorKey,
  linesBody,
  openDocument,
  STATUS_TONE,
  uninvoicedRows,
  type Invoice,
  type LineDraft,
} from "@/lib/invoices";
import { moneyLang } from "@/lib/money";

interface ScheduleRow {
  schedule_id: string;
  kind: "deposit" | "instalment" | "balance";
  seq?: number;
  amount: string;
  currency: string;
  due_on: string;
  status: string;
}

const EMPTY_LINE: LineDraft = { description: "", quantity: "1", unitAmount: "" };
const isBlank = (row: LineDraft) => !row.description && !row.unitAmount && row.quantity === EMPTY_LINE.quantity;

export function InvoicesPanel({
  tripId,
  invoices,
  schedule,
  role,
  lang,
  locale,
  timeZone,
  closed: closedProp = false,
  client,
}: {
  tripId: string;
  invoices: Invoice[];
  schedule: ScheduleRow[];
  role: string;
  lang: Lang;
  locale: DateLocale;
  /** The agency timezone (the list's `timezone`): the claim note's deadline reads the same as on /payments. */
  timeZone: string;
  /** S262 (C12 §2.7): the trip is cancelled (or being cancelled): no new invoice; what is kept stays workable. */
  closed?: boolean;
  /** AA-1334: who is billed (the trip lead), named by every confirm step of a money decision. */
  client?: string | null;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  // AA-957 S262 round 3: the page's closed state (the cancel run closes the card at once, before the server refresh).
  const closed = useTripClosed(closedProp);
  const updating = useTripUpdating();
  const tr = (key: string) => t(lang, key as MessageKey);
  const bills = canBill(role) && !updating;
  const [busy, setBusy] = useState(false);
  // `at`: the invoice a refusal belongs to, so it shows under that invoice's buttons (AA-1334), not at the card's top.
  const [message, setMessage] = useState<{ tone: "danger" | "success"; text: string; at?: string } | null>(null);
  const { confirm, dialog } = useConfirm();
  const [typing, setTyping] = useState(false);
  const [kind, setKind] = useState<"adjustment" | "service_fee">("adjustment");
  // AA-1219: a typed invoice bills the client in an enabled currency (the trip's while enabled, else USD)
  const enabledList = useEnabledCurrencies();
  const startCurrency = defaultCurrency(enabledList, { preferred: schedule[0]?.currency }) || "USD";
  const [currency, setCurrency] = useState(startCurrency);
  const [openedCurrency, setOpenedCurrency] = useState(startCurrency);
  const [rows, setRows] = useState<LineDraft[]>([{ ...EMPTY_LINE }]);
  const [includeTrip, setIncludeTrip] = useState(false);
  const [memo, setMemo] = useState("");
  const open = uninvoicedRows(schedule, invoices);
  const typed = kind !== "adjustment" || currency !== openedCurrency || includeTrip || memo !== "" || !rows.every(isBlank);
  const { ifClean, unsavedDialog } = useUnsavedClose(typed, { saving: busy, open: typing && bills && !closed }); // AA-1238

  /** The form starts empty every time: nothing of the last invoice (its lines, "include the trip") goes in the next. */
  function openTyped() {
    setKind("adjustment");
    setCurrency(startCurrency);
    setOpenedCurrency(startCurrency);
    setRows([{ ...EMPTY_LINE }]);
    setIncludeTrip(false);
    setMemo("");
    setTyping(true);
  }

  async function run<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown, done?: string, at?: string): Promise<T | null> {
    setBusy(true);
    setMessage(null);
    const res = await bffSend<T>(method, path, body);
    setBusy(false);
    if (!res.ok) {
      setMessage({ tone: "danger", text: tr(invoiceErrorKey(res.detail)), at });
      return null;
    }
    if (done) setMessage({ tone: "success", text: tr(done) });
    if (method !== "GET") router.refresh();
    return res.data;
  }

  async function createTyped(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const built = linesBody(rows);
    if (!built.ok) {
      setMessage({ tone: "danger", text: tr(built.key) });
      return;
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      setMessage({ tone: "danger", text: tr("invoice.error.invalid_currency") });
      return;
    }
    const body = { kind, currency, lines: built.lines, memo: memo.trim() || null, include_trip_lines: includeTrip };
    if (await run("POST", `trips/${tripId}/invoices`, body, "invoice.created")) setTyping(false);
  }

  async function showDocument(invoiceId: string) {
    const doc = await run<{ html: string }>("GET", `invoices/${invoiceId}/document`, undefined, undefined, invoiceId);
    if (doc) openDocument(doc.html);
  }

  // AA-1334: a void and a refused claim name the invoice, its amount and the client before they post.
  const named = (inv: Invoice) => ({
    number: inv.number ?? tr("invoice.draftNumber"),
    amount: formatMoney(inv.total_amount, inv.currency, moneyLang(locale)),
    client: client || tr("money.client"),
  });

  async function voidInvoice(inv: Invoice) {
    const reason = await confirm({
      title: fmt(tr("money.invoice.voidTitle"), named(inv)),
      body: tr("money.invoice.voidBody"),
      confirmLabel: tr("invoice.confirmVoid"),
      destructive: true,
      reason: { label: tr("invoice.voidReasonLabel"), required: true, maxLength: 500 },
      testId: "invoice-void-confirm",
    });
    if (reason) await run("POST", `invoices/${inv.invoice_id}/void`, { reason }, "invoice.voided", inv.invoice_id);
  }

  async function rejectClaim(inv: Invoice) {
    const ok = await confirm({
      title: fmt(tr("money.invoice.rejectClaimTitle"), named(inv)),
      body: fmt(tr("money.invoice.rejectClaimBody"), named(inv)),
      confirmLabel: tr("invoice.claim.reject"),
      testId: "invoice-reject-claim-confirm",
    });
    if (ok !== null) await run("POST", `invoices/${inv.invoice_id}/reject-claim`, undefined, "invoice.claim.rejected", inv.invoice_id);
  }

  const setRow = (i: number, patch: Partial<LineDraft>) =>
    setRows((current) => current.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  return (
    <Panel title={tr("invoice.panel")} testId="trip-invoices">
      <div data-hydrated={hydrated ? "true" : undefined} style={{ display: "grid", gap: 12, minWidth: 0 }}>
        {message && !message.at && (
          <p role="status" data-testid="invoice-message" style={{ margin: 0, fontSize: 13, color: message.tone === "danger" ? K.danger : K.success }}>
            {message.text}
          </p>
        )}
        {updating && invoices.length > 0 && (
          <p data-testid="invoice-updating" style={{ margin: 0, fontSize: 12.5, color: K.muted }}>
            {tr("invoice.updating")}
          </p>
        )}
        {invoices.length === 0 && <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("invoice.none")}</p>}
        {invoices.map((inv) => (
          <div key={inv.invoice_id} data-testid="invoice-row" data-status={inv.status} style={{ display: "grid", gap: 6, padding: "8px 0", borderTop: `1px solid ${K.line}` }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
              <strong>{inv.number ?? tr("invoice.draftNumber")}</strong>
              <span>{tr(`invoice.kind.${inv.kind}`)}</span>
              <span>{formatMoney(inv.total_amount, inv.currency, moneyLang(locale))}</span>
              {inv.due_on && <span style={{ color: K.muted }}>{fmt(tr("invoice.dueOn"), { date: formatDate(inv.due_on, locale) })}</span>}
              <Badge tone={STATUS_TONE[inv.status]}>{tr(`invoice.status.${inv.status}`)}</Badge>
            </div>
            {inv.void_reason && <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{fmt(tr("invoice.voidReason"), { reason: inv.void_reason })}</p>}
            <ClaimLine invoice={inv} lang={lang} locale={locale} timeZone={timeZone} />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button size="sm" variant="secondary" disabled={!hydrated || busy} onClick={() => showDocument(inv.invoice_id)}>
                {tr("invoice.document")}
              </Button>
              {bills && !closed && inv.actions.includes("issue") && (
                <Button size="sm" disabled={!hydrated || busy} onClick={() => run("POST", `invoices/${inv.invoice_id}/issue`, undefined, "invoice.issued", inv.invoice_id)}>
                  {tr("invoice.issue")}
                </Button>
              )}
              {bills && inv.actions.includes("reject_claim") && (
                <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => void rejectClaim(inv)}>
                  {tr("invoice.claim.reject")}
                </Button>
              )}
              {bills && inv.actions.includes("void") && (
                <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => void voidInvoice(inv)}>
                  {tr("invoice.void")}
                </Button>
              )}
            </div>
            <Refusal text={message?.at === inv.invoice_id ? message.text : null} testId="invoice-error" />
            <InvoiceMoney invoice={inv} client={client} role={role} lang={lang} locale={locale} closed={closed} readOnly={updating} onMessage={(tone, text) => setMessage(text === null ? null : { tone, text })} />
          </div>
        ))}

        {bills && !closed && open.length > 0 && (
          <section data-testid="invoice-from-schedule" style={{ display: "grid", gap: 6 }}>
            <h3 style={{ margin: 0, fontSize: 13, color: K.ink }}>{tr("invoice.toInvoice")}</h3>
            {open.map((row) => (
              <div key={row.schedule_id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
                <span>{row.kind === "instalment" ? `${tr("invoice.kind.instalment")} ${row.seq ?? 1}` : tr(`invoice.kind.${row.kind}`)}</span>
                <span>{formatMoney(row.amount, row.currency, moneyLang(locale))}</span>
                <Button size="sm" disabled={!hydrated || busy} onClick={() => run("POST", `trips/${tripId}/invoices`, { schedule_id: row.schedule_id }, "invoice.created")}>
                  {tr("invoice.create")}
                </Button>
              </div>
            ))}
          </section>
        )}

        {bills && !closed && !typing && (
          <div>
            <Button size="sm" variant="secondary" disabled={!hydrated || busy} onClick={openTyped}>
              {tr("invoice.newTyped")}
            </Button>
          </div>
        )}
        {bills && !closed && typing && (
          <form onSubmit={createTyped} data-testid="invoice-typed-form" style={{ display: "grid", gap: 8, minWidth: 0 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Field label={tr("invoice.kindLabel")}>
                <Select
                  size="sm"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as "adjustment" | "service_fee")}
                  options={[
                    { value: "adjustment", label: tr("invoice.kind.adjustment") },
                    { value: "service_fee", label: tr("invoice.kind.service_fee") },
                  ]}
                />
              </Field>
              <Field label={tr("proposal.currency")}>
                <CurrencySelect size="sm" value={currency} style={{ width: 90 }} onChange={(e) => setCurrency(e.target.value)} />
              </Field>
            </div>
            {rows.map((row, i) => (
              <div key={i} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }} data-testid="invoice-line-input">
                <Field label={tr("invoice.description")} style={{ flex: "3 1 220px", minWidth: 0 }}>
                  <Input size="sm" value={row.description} maxLength={300} onChange={(e) => setRow(i, { description: e.target.value })} />
                </Field>
                <Field label={tr("invoice.quantity")} style={{ flex: "0 1 90px" }}>
                  <Input size="sm" inputMode="decimal" value={row.quantity} onChange={(e) => setRow(i, { quantity: e.target.value })} />
                </Field>
                <Field label={tr("invoice.unitAmount")} style={{ flex: "1 1 120px" }}>
                  <Input size="sm" inputMode="decimal" value={row.unitAmount} onChange={(e) => setRow(i, { unitAmount: e.target.value })} />
                </Field>
              </div>
            ))}
            <div>
              <Button type="button" size="sm" variant="ghost" disabled={rows.length >= 50} onClick={() => setRows((r) => [...r, { ...EMPTY_LINE }])}>
                {tr("invoice.addLine")}
              </Button>
            </div>
            <Field label={tr("invoice.memo")} hint={tr("invoice.memoHint")}>
              <Textarea rows={2} value={memo} maxLength={2000} onChange={(e) => setMemo(e.target.value)} />
            </Field>
            <Checkbox label={tr("invoice.includeTrip")} checked={includeTrip} onChange={(e) => setIncludeTrip(e.target.checked)} />
            <div style={{ display: "flex", gap: 8 }}>
              <Button type="submit" size="sm" disabled={!hydrated || busy}>
                {tr("invoice.saveDraft")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => ifClean(() => setTyping(false))}>
                {tr("trip.cancel")}
              </Button>
            </div>
          </form>
        )}
        {dialog}
        {unsavedDialog}
      </div>
    </Panel>
  );
}

/** Slice 4: "Client says paid; verify before <time>", "Payment received; holding the AA places again", ... */
function ClaimLine({ invoice, lang, locale, timeZone }: { invoice: Invoice; lang: Lang; locale: DateLocale; timeZone: string }) {
  const note = claimNote(invoice);
  if (!note) return null;
  const vars: Record<string, string> = { ...note.vars };
  // The agency timezone with its label (S261 F2): the server render and the browser print the same time.
  if (vars.until) vars.until = formatInstant(vars.until, locale, timeZone);
  if ("code" in vars) vars.code = t(lang, `invoice.rehold.${vars.code || "other"}` as MessageKey) ?? vars.code;
  const danger = invoice.status === "paid_unfulfillable" || invoice.pay_window?.state === "expired";
  return (
    <p data-testid="invoice-claim-note" style={{ margin: 0, fontSize: 12.5, color: danger ? K.danger : K.amber }}>
      {fmt(t(lang, note.key as MessageKey), vars)}
    </p>
  );
}
