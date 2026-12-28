"use client";
// web/components/invoices/InvoiceMoney.tsx — the money of one invoice on the trip's Invoices card (card CRM-23 slice
// 3; design v3 M7, A-03 Payments): paid / refunded / still owed, every payment and refund entry, "Record payment"
// (partial payments; the money reached the agency's own account outside the CRM: bank transfer, cash, its own card
// terminal), "Request refund" on a payment (never more than is left to ask back), and the refund requests with their
// next step (RefundActions). Owner and agent move money; the assistant reads.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, K, Select, useHydrated, formatMoney } from "@/app/_kit";
import { DateInput } from "@/components/DateInput";
import { RefundActions } from "@/components/invoices/RefundActions";
import { Refusal } from "@/components/Refusal";
import { useConfirm } from "@/components/useConfirm";
import { useFormChanged } from "@/components/useFormChanged";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { canBill, invoiceErrorKey, type Invoice } from "@/lib/invoices";
import { amountOf, PAY_METHODS } from "@/lib/proposals";
import { moneyLang } from "@/lib/money";

/** The `at` of the payment form (a refund form uses its payment's id). */
const PAY = "pay";

export function InvoiceMoney({
  invoice,
  role,
  lang,
  locale,
  closed = false,
  readOnly = false,
  client,
  onMessage,
}: {
  invoice: Invoice;
  role: string;
  lang: Lang;
  locale: DateLocale;
  /** S262: the trip is cancelled: a payment whose refund the cancel already proposed offers no second request. */
  closed?: boolean;
  /** S262 round 3: the trip's cancel run is being applied (TripClosed "updating"): amounts only, no money action. */
  readOnly?: boolean;
  /** AA-1334: who paid (the trip lead), named by the confirm steps. */
  client?: string | null;
  /** What the card above says; null clears an earlier line when a new action starts. */
  onMessage: (tone: "danger" | "success", text: string | null) => void;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const bills = canBill(role) && !readOnly;
  const [busy, setBusy] = useState(false);
  // AA-1334: a refusal stays beside the form that was sent (the payment form, or one payment's refund form).
  const [error, setError] = useState<{ at: string; text: string } | null>(null);
  const { confirm, dialog } = useConfirm();
  const [paying, setPaying] = useState(false);
  const [method, setMethod] = useState("bank_transfer");
  const [refunding, setRefunding] = useState<string | null>(null);
  // AA-1238: the payment form and a refund form may be open together; each asks for itself, and one leave asks once.
  const payTyped = useFormChanged();
  const payClose = useUnsavedClose(payTyped.changed, { saving: busy });
  const refundTyped = useFormChanged();
  const refundClose = useUnsavedClose(refundTyped.changed, { saving: busy });
  const payments = invoice.payments ?? [];
  const refunds = invoice.refund_requests ?? [];
  const money = (v: string | undefined) => formatMoney(v ?? null, invoice.currency, moneyLang(locale));
  const refundOpen = (paymentId: string) => refunds.some((r) => r.payment_id === paymentId && (r.status === "proposed" || r.status === "approved"));
  // S262 fix pass: a form opened before the cancel run closes when the trip closes or its cancel run is being applied
  // (the run may propose this very refund); the agent opens it again on the refreshed view if a refund is still due.
  const locked = closed || readOnly;
  const [wasLocked, setWasLocked] = useState(locked);
  if (wasLocked !== locked) {
    setWasLocked(locked);
    if (locked) {
      setRefunding(null);
      setPaying(false);
    }
  }
  /** "Request refund" (and its form) for this payment: what is left to ask back, none already open on a closed trip. */
  const canRefund = (p: { payment_id: string; entry_kind: string; refundable_amount?: string }) =>
    bills && p.entry_kind === "payment" && Number(p.refundable_amount ?? 0) > 0 && !(closed && refundOpen(p.payment_id));

  function openPayment() {
    setError(null);
    setMethod("bank_transfer");
    setPaying(true);
  }

  /** The refund form of one payment (null closes it); the form open now asks first when something is typed in it. */
  const showRefund = (paymentId: string | null) =>
    refundClose.ifClean(() => {
      setError(null);
      setRefunding(paymentId);
    });

  async function post(at: string, path: string, body: unknown, done: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    onMessage("success", null);
    const res = await bffSend("POST", path, body);
    setBusy(false);
    if (!res.ok) {
      setError({ at, text: tr(invoiceErrorKey(res.detail)) });
      return false;
    }
    onMessage("success", tr(done));
    router.refresh();
    return true;
  }

  async function confirmPayment(amount: string): Promise<boolean> {
    const ok = await confirm({
      title: fmt(tr("money.payment.confirmTitle"), { amount: money(amount), client: client || tr("money.client") }),
      body: fmt(tr("money.payment.confirmBody"), { number: invoice.number ?? tr("invoice.draftNumber") }),
      confirmLabel: tr("payment.confirm"),
      testId: "payment-confirm",
    });
    return ok !== null;
  }

  async function recordPayment(form: HTMLFormElement) {
    const data = new FormData(form);
    const amount = amountOf(String(data.get("amount") ?? ""));
    if (!amount) {
      setError({ at: PAY, text: tr("invoice.error.invalid_amount_value") });
      return;
    }
    const day = String(data.get("received_on") ?? "");
    const reference = String(data.get("reference") ?? "").trim();
    const body = { amount, method, received_on: day || null, reference: reference || null };
    if (!(await confirmPayment(amount))) return;
    if (await post(PAY, `invoices/${invoice.invoice_id}/payments`, body, "payment.recorded")) setPaying(false);
  }

  async function requestRefund(paymentId: string, form: HTMLFormElement) {
    const data = new FormData(form);
    const amount = amountOf(String(data.get("amount") ?? ""));
    const reason = String(data.get("reason") ?? "").trim();
    if (!amount || !reason) {
      setError({ at: paymentId, text: tr("refund.error.form") });
      return;
    }
    if (await post(paymentId, `payments/${paymentId}/refund-requests`, { amount, reason }, "refund.requested")) setRefunding(null);
  }

  const refusal = (at: string) => <Refusal text={error?.at === at ? error.text : null} testId="invoice-money-error" />;

  if (invoice.status === "draft" || invoice.status === "void") return null;
  return (
    <div data-testid="invoice-money" style={{ display: "grid", gap: 6, paddingLeft: 10, borderLeft: `2px solid ${K.line}` }}>
      <p style={{ margin: 0, fontSize: 12.5, color: K.muted }} data-testid="invoice-balance">
        {fmt(tr("payment.summary"), { paid: money(invoice.paid_amount), refunded: money(invoice.refunded_amount), balance: money(invoice.balance_amount) })}
      </p>
      {payments.map((p) => (
        <div key={p.payment_id} data-testid="payment-row" data-kind={p.entry_kind} style={{ display: "grid", gap: 4, fontSize: 13 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span>{tr(p.entry_kind === "refund" ? "payment.refundEntry" : "payment.entry")}</span>
            <strong>{money(p.amount)}</strong>
            <span style={{ color: K.muted }}>
              {formatDate(p.received_on, locale)} · {tr(`proposal.method.${p.method}`)}
              {p.reference ? ` · ${p.reference}` : ""}
            </span>
            {canRefund(p) && refunding !== p.payment_id && (
              <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => showRefund(p.payment_id)}>
                {tr("refund.request")}
              </Button>
            )}
          </div>
          {refunding === p.payment_id && canRefund(p) && (
            <form
              {...refundTyped.formProps}
              data-testid="refund-request-form"
              style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}
              onSubmit={(e) => {
                e.preventDefault();
                void requestRefund(p.payment_id, e.currentTarget);
              }}
            >
              <Field label={tr("refund.amountLabel")} hint={fmt(tr("refund.upTo"), { amount: money(p.refundable_amount) })}>
                <Input size="sm" name="amount" inputMode="decimal" defaultValue={p.refundable_amount} style={{ width: 130 }} />
              </Field>
              <Field label={tr("refund.reasonLabel")} style={{ flex: "1 1 220px", minWidth: 0 }}>
                <Input size="sm" name="reason" maxLength={500} />
              </Field>
              <Button type="submit" size="sm" disabled={!hydrated || busy}>
                {tr("refund.submit")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => showRefund(null)}>
                {tr("trip.cancel")}
              </Button>
              {refusal(p.payment_id)}
            </form>
          )}
        </div>
      ))}
      {refunds.map((r) => (
        <RefundActions key={r.refund_id} refund={r} role={role} lang={lang} locale={locale} client={client} onMessage={onMessage} readOnly={readOnly} />
      ))}
      {bills && invoice.actions.includes("record_payment") && !paying && (
        <div>
          <Button size="sm" disabled={!hydrated || busy} onClick={openPayment}>
            {tr("payment.record")}
          </Button>
        </div>
      )}
      {bills && paying && (
        <form
          {...payTyped.formProps}
          data-testid="payment-form"
          style={{ display: "grid", gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void recordPayment(e.currentTarget);
          }}
        >
          <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{tr("payment.help")}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Field label={tr("payment.amount")}>
              <Input size="sm" name="amount" inputMode="decimal" defaultValue={invoice.balance_amount} style={{ width: 140 }} />
            </Field>
            <Field label={tr("proposal.method")}>
              <Select size="sm" value={method} onChange={(e) => setMethod(e.target.value)} options={PAY_METHODS.map((m) => ({ value: m, label: tr(`proposal.method.${m}`) }))} />
            </Field>
          </div>
          <DateInput locale={locale} name="received_on" label={tr("proposal.receivedOn")} help={tr("proposal.receivedOnHelp")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
          <Field label={tr("payment.reference")} hint={tr("payment.referenceHint")}>
            <Input size="sm" name="reference" maxLength={120} />
          </Field>
          <div style={{ display: "flex", gap: 8 }}>
            <Button type="submit" size="sm" disabled={!hydrated || busy}>
              {tr("payment.confirm")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => payClose.ifClean(() => setPaying(false))}>
              {tr("trip.cancel")}
            </Button>
          </div>
          {refusal(PAY)}
        </form>
      )}
      {dialog}
      {payClose.unsavedDialog}
      {refundClose.unsavedDialog}
    </div>
  );
}
