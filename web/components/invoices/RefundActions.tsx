"use client";
// web/components/invoices/RefundActions.tsx — one refund request and its next step (card CRM-23 slice 3; design v3
// §4.6, C12): proposed -> Approve / Reject (owner any amount, an agent up to the agency threshold: the API answers
// above_threshold and the owner decides), approved -> "Mark refunded" with how and when the agency returned the money
// (it moved outside the CRM, from the agency's own account). Used on the trip's Invoices card and on A-10 Payments.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Field, Input, K, Select, useHydrated, formatMoney } from "@/app/_kit";
import { DateInput } from "@/components/DateInput";
import { Refusal } from "@/components/Refusal";
import { useConfirm } from "@/components/useConfirm";
import { useFormChanged } from "@/components/useFormChanged";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { invoiceErrorKey, REFUND_TONE, refundStep, thresholdLimit, type RefundRequest } from "@/lib/invoices";
import { PAY_METHODS } from "@/lib/proposals";
import { moneyLang } from "@/lib/money";

/** Who gets the money back: the refund's own client, the trip's, else the trip by name. */
function whoIsPaid(refund: RefundRequest, client: string | null | undefined, fallback: string): string {
  return refund.client_name || client || refund.trip_title || fallback;
}

export function RefundActions({
  refund,
  role,
  lang,
  locale,
  client,
  onMessage,
  readOnly = false,
}: {
  refund: RefundRequest;
  role: string;
  lang: Lang;
  locale: DateLocale;
  /** Who gets the money back, for the confirm step (AA-1334): the refund's own client name first, then this. */
  client?: string | null;
  /** Success only: a refusal stays beside the button that was pressed. */
  /** What the card above says; null clears an earlier line when a new action starts. */
  onMessage: (tone: "danger" | "success", text: string | null) => void;
  /** S262 round 3: the trip's cancel run is being applied (TripClosed "updating"): the status only, no next step. */
  readOnly?: boolean;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const step = readOnly ? null : refundStep(refund, role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);
  const [method, setMethod] = useState("bank_transfer");
  const { confirm, dialog } = useConfirm();
  const typed = useFormChanged();
  const { ifClean, unsavedDialog } = useUnsavedClose(typed.changed, { saving: busy }); // AA-1238
  const amount = formatMoney(refund.amount, refund.currency, moneyLang(locale));
  const who = whoIsPaid(refund, client, tr("money.client"));

  // AA-1218: a refund decision names the amount and waits for a confirm; a rejection needs its reason (it becomes the
  // decision note the requester reads).
  async function decide(kind: "approve" | "reject") {
    const reason = await confirm({
      title: fmt(tr(kind === "approve" ? "refund.confirmApproveTitle" : "refund.confirmRejectTitle"), { amount, client: who }),
      body: tr(kind === "approve" ? "refund.confirmApproveBody" : "refund.confirmRejectBody"),
      confirmLabel: tr(kind === "approve" ? "refund.approve" : "refund.reject"),
      destructive: kind === "reject",
      reason: { label: tr(kind === "approve" ? "refund.noteLabel" : "refund.rejectReasonLabel"), required: kind === "reject", maxLength: 500 },
      testId: `refund-${kind}-confirm`,
    });
    if (reason === null) return;
    await send(kind, { note: reason || null }, kind === "approve" ? "refund.approved" : "refund.rejected");
  }

  // AA-1334: money already returned is recorded for good, so it names the amount and the client first.
  async function execute(body: { method: string; refunded_on: string | null; reference: string | null }) {
    const ok = await confirm({
      title: fmt(tr("money.refund.confirmExecuteTitle"), { amount, client: who }),
      body: tr("money.refund.confirmExecuteBody"),
      confirmLabel: tr("refund.confirmRefunded"),
      testId: "refund-execute-confirm",
    });
    if (ok !== null) await send("execute", body, "refund.executed");
  }

  async function send(path: string, body: unknown, done: string) {
    setBusy(true);
    setError(null);
    onMessage("success", null);
    const res = await bffSend("POST", `refund-requests/${refund.refund_id}/${path}`, body);
    setBusy(false);
    if (!res.ok) {
      // AA-1096 S280: an agent's refusal names the limit it is held to (the owner sets it on Settings > Currency and exchange rates)
      const limit = thresholdLimit(res.body);
      setError(
        res.detail === "above_threshold" && limit
          ? fmt(tr("invoice.error.above_threshold_limit"), { limit: formatMoney(limit.amount, limit.currency, moneyLang(locale)) })
          : tr(invoiceErrorKey(res.detail)),
      );
      return;
    }
    onMessage("success", tr(done));
    setExecuting(false);
    router.refresh();
  }

  function openForm() {
    setError(null);
    setMethod("bank_transfer");
    setExecuting(true);
  }

  return (
    <div data-testid="refund-request" data-status={refund.status} style={{ display: "grid", gap: 6, fontSize: 13 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span>{fmt(tr("refund.amount"), { amount: formatMoney(refund.amount, refund.currency, moneyLang(locale)) })}</span>
        <Badge tone={REFUND_TONE[refund.status]}>{tr(`refund.status.${refund.status}`)}</Badge>
        <span style={{ color: K.muted, overflowWrap: "anywhere" }}>{refund.reason}</span>
        {refund.executed_at && <span style={{ color: K.muted }}>{formatDate(refund.executed_at.slice(0, 10), locale)}</span>}
      </div>
      {refund.decision_note && <span style={{ color: K.muted, fontSize: 12.5 }}>{fmt(tr("refund.note"), { note: refund.decision_note })}</span>}
      {step === "decide" && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Button size="sm" disabled={!hydrated || busy} onClick={() => void decide("approve")}>
            {tr("refund.approve")}
          </Button>
          <Button size="sm" variant="ghost" disabled={!hydrated || busy} onClick={() => void decide("reject")}>
            {tr("refund.reject")}
          </Button>
        </div>
      )}
      {step === "execute" && !executing && (
        <div>
          <Button size="sm" disabled={!hydrated || busy} onClick={openForm}>
            {tr("refund.markRefunded")}
          </Button>
        </div>
      )}
      {step === "execute" && executing && (
        <form
          {...typed.formProps}
          data-testid="refund-execute-form"
          style={{ display: "grid", gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const day = String(data.get("refunded_on") ?? "");
            const reference = String(data.get("reference") ?? "").trim();
            void execute({ method, refunded_on: day || null, reference: reference || null });
          }}
        >
          <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{tr("refund.executeHelp")}</p>
          <Field label={tr("proposal.method")}>
            <Select size="sm" value={method} onChange={(e) => setMethod(e.target.value)} options={PAY_METHODS.map((m) => ({ value: m, label: tr(`proposal.method.${m}`) }))} />
          </Field>
          <DateInput locale={locale} name="refunded_on" label={tr("refund.refundedOn")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
          <Field label={tr("payment.reference")} hint={tr("payment.referenceHint")}>
            <Input size="sm" name="reference" maxLength={120} />
          </Field>
          <div style={{ display: "flex", gap: 8 }}>
            <Button type="submit" size="sm" disabled={!hydrated || busy}>
              {tr("refund.confirmRefunded")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => ifClean(() => setExecuting(false))}>
              {tr("trip.cancel")}
            </Button>
          </div>
        </form>
      )}
      <Refusal text={error} testId="refund-error" />
      {dialog}
      {unsavedDialog}
    </div>
  );
}
