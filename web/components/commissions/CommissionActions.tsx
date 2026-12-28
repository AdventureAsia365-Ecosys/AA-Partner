"use client";
// web/components/commissions/CommissionActions.tsx — the follow-up of one commission (card CRM-27, Module 13; design
// v3 M13, R17): expected -> "Mark claimed" (the agency's own reference), "Record received" (amount, currency, the day
// it arrived: another currency is converted at that day's rate), "Write off" (a reason, a note), a new due date;
// claimed -> received, "Undo claim", write off. Owner and agent only (the API refuses the assistant). Used on A-12.
// S262 (AA-957 live): the success message is a page toast (kit ToastProvider in the CRM shell), so it stays in view
// when the row leaves the filter after router.refresh() (a received row leaves "To collect"); a refusal stays on the
// row. AA-1334: one button on the row, the next step of the status (claim, then record received); the rest sits in the
// row menu, every form in a drawer, and what closes a commission (received, written off) is confirmed first with its
// amount and supplier. A refusal shows beside the button that was pressed. The forms wrap at phone width (every field min-width 0, the amount and currency side by side only when they fit).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Drawer, Field, Input, K, RowMenu, type RowMenuItem, Select, formatMoney, useHydrated, useToast, SPACE, TYPE } from "@/app/_kit";
import { DateInput } from "@/components/DateInput";
import { Refusal } from "@/components/Refusal";
import { useConfirm } from "@/components/useConfirm";
import { useFormChanged } from "@/components/useFormChanged";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { type Commission, commissionActions, commissionErrorKey, WRITE_OFF_REASONS } from "@/lib/commissions";
import type { DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { moneyLang } from "@/lib/money";

type Form = null | "claim" | "receive" | "write_off" | "due";

const FORM_TITLE = { claim: "commission.claim", receive: "commission.receive", write_off: "commission.writeOff", due: "commission.saveDue" } as const;

/** The row menu: every action the status allows besides the one on the button. */
function moreActions(actions: string[], primary: string, busy: boolean, tr: (key: string) => string, open: (form: Form) => void, unclaim: () => void): RowMenuItem[] {
  const items: RowMenuItem[] = [];
  if (primary !== "receive" && actions.includes("receive")) items.push({ label: tr("commission.receive"), onSelect: () => open("receive") });
  if (actions.includes("unclaim")) items.push({ label: tr("commission.unclaim"), disabled: busy, onSelect: unclaim });
  if (actions.includes("due")) items.push({ label: tr("commission.saveDue"), onSelect: () => open("due") });
  if (actions.includes("write_off")) items.push({ label: tr("commission.writeOff"), danger: true, divider: true, onSelect: () => open("write_off") });
  return items;
}

export function CommissionActions({ commission, lang, locale }: { commission: Commission; lang: Lang; locale: DateLocale }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const toast = useToast();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [form, setForm] = useState<Form>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState<string>(WRITE_OFF_REASONS[0]);
  const { confirm, dialog } = useConfirm();
  const typed = useFormChanged(); // the one form open in the drawer
  const { ifClean, unsavedDialog } = useUnsavedClose(typed.changed, { saving: busy }); // AA-1238
  const closeForm = () => ifClean(() => setForm(null));
  const actions = commissionActions(commission);
  const base = `commissions/${commission.commission_id}`;

  async function send(method: "POST" | "PATCH", path: string, body: unknown, done: string) {
    setBusy(true);
    setError(null);
    const res = await bffSend(method, path, body);
    setBusy(false);
    if (!res.ok) {
      setError(tr(commissionErrorKey(res.detail)));
      return;
    }
    toast.success(tr(done));
    setForm(null);
    router.refresh();
  }

  // AA-1334: a received or written-off commission is closed, so both name the amount, the supplier and the trip first.
  async function close(kind: "receive" | "writeOff", amount: string, body: unknown) {
    const vars = { amount, supplier: commission.supplier_name, trip: commission.trip_title };
    const ok = await confirm({
      title: fmt(tr(amount ? `money.commission.${kind}Title` : "money.commission.writeOffUnknownTitle"), vars),
      body: fmt(tr(`money.commission.${kind}Body`), vars),
      confirmLabel: tr(`commission.${kind}`),
      destructive: kind === "writeOff",
      testId: `commission-${kind === "receive" ? "receive" : "write-off"}-confirm`,
    });
    if (ok === null) return;
    if (kind === "receive") await send("POST", `${base}/receive`, body, "commission.received");
    else await send("POST", `${base}/write-off`, body, "commission.writtenOff");
  }

  function open(next: Form) {
    setError(null);
    setReason(WRITE_OFF_REASONS[0]);
    setForm(next);
  }

  if (actions.length === 0) return null;
  const primary = actions[0] === "claim" ? "claim" : "receive";
  const expected = commission.commission_expected;
  const cancel = (
    <Button type="button" size="sm" variant="ghost" onClick={closeForm}>
      {tr("commission.close")}
    </Button>
  );
  return (
    <div data-testid="commission-actions" style={{ display: "grid", gap: 8, fontSize: 13, minWidth: 0, textAlign: "left" }}>
      <div style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "center" }}>
        <Button size="sm" disabled={!hydrated || busy} onClick={() => open(primary)}>
          {tr(`commission.${primary}`)}
        </Button>
        <RowMenu
          label={`${tr("money.more")}: ${commission.supplier_name}, ${commission.trip_title}`}
          testId="commission-menu"
          items={moreActions(actions, primary, busy, tr, open, () => void send("POST", `${base}/unclaim`, undefined, "commission.unclaimed"))}
        />
      </div>
      <Drawer
        open={form !== null}
        onClose={closeForm}
        title={form && tr(FORM_TITLE[form])}
        width={420}
        testId="commission-drawer"
      >
      <div style={{ display: "grid", gap: SPACE.lg, minWidth: 0, fontSize: TYPE.small }}>
      <p style={{ margin: 0, overflowWrap: "anywhere" }} data-testid="commission-subject">
        <strong>{commission.supplier_name}</strong> · {commission.trip_title}
        {expected && <> · {formatMoney(expected.amount, expected.currency, moneyLang(locale))}</>}
      </p>
      {form === "claim" && (
        <form
          {...typed.formProps}
          data-testid="commission-claim-form"
          style={{ display: "grid", gap: 8, minWidth: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            const ref = String(new FormData(e.currentTarget).get("reference") ?? "").trim();
            void send("POST", `${base}/claim`, { reference: ref || null }, "commission.claimed");
          }}
        >
          <Field label={tr("commission.claimRef")} hint={tr("commission.claimRefHint")} style={{ minWidth: 0 }}>
            <Input size="sm" name="reference" maxLength={80} style={{ width: "100%" }} />
          </Field>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button type="submit" size="sm" disabled={!hydrated || busy}>
              {tr("commission.claim")}
            </Button>
            {cancel}
          </div>
        </form>
      )}
      {form === "receive" && (
        <form
          {...typed.formProps}
          data-testid="commission-receive-form"
          style={{ display: "grid", gap: 8, minWidth: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const day = String(data.get("received_on") ?? "");
            const ref = String(data.get("reference") ?? "").trim();
            const amount = String(data.get("amount") ?? "").trim();
            const currency = String(data.get("currency") ?? "").trim().toUpperCase();
            const read = /^\d+(\.\d+)?$/.test(amount) ? formatMoney(amount, currency, moneyLang(locale)) : `${amount} ${currency}`;
            void close("receive", read, { amount, currency, received_on: day || null, reference: ref || null });
          }}
        >
          <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{tr("commission.receiveHelp")}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Field label={tr("commission.amount")} style={{ flex: "1 1 120px", minWidth: 0 }}>
              <Input size="sm" name="amount" inputMode="decimal" required defaultValue={commission.commission_expected?.amount ?? ""} style={{ width: "100%" }} />
            </Field>
            <Field label={tr("commission.currency")} style={{ flex: "0 1 90px", minWidth: 0 }}>
              <Input size="sm" name="currency" maxLength={3} required defaultValue={commission.commission_expected?.currency ?? ""} style={{ width: "100%" }} />
            </Field>
          </div>
          <DateInput locale={locale} name="received_on" label={tr("commission.receivedOn")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} />
          <Field label={tr("commission.reference")} hint={tr("commission.referenceHint")} style={{ minWidth: 0 }}>
            <Input size="sm" name="reference" maxLength={80} style={{ width: "100%" }} />
          </Field>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button type="submit" size="sm" disabled={!hydrated || busy}>
              {tr("commission.receive")}
            </Button>
            {cancel}
          </div>
        </form>
      )}
      {form === "write_off" && (
        <form
          {...typed.formProps}
          data-testid="commission-write-off-form"
          style={{ display: "grid", gap: 8, minWidth: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            const note = String(new FormData(e.currentTarget).get("note") ?? "").trim();
            void close("writeOff", expected ? formatMoney(expected.amount, expected.currency, moneyLang(locale)) : "", { reason, note: note || null });
          }}
        >
          <Field label={tr("commission.writeOffReason")}>
            <Select size="sm" value={reason} onChange={(e) => setReason(e.target.value)} options={WRITE_OFF_REASONS.map((r) => ({ value: r, label: tr(`commission.writeOffReason.${r}`) }))} />
          </Field>
          <Field label={tr("commission.note")} style={{ minWidth: 0 }}>
            <Input size="sm" name="note" maxLength={500} style={{ width: "100%" }} />
          </Field>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button type="submit" size="sm" variant="danger" disabled={!hydrated || busy}>
              {tr("commission.writeOff")}
            </Button>
            {cancel}
          </div>
        </form>
      )}
      {form === "due" && (
        <form
          {...typed.formProps}
          data-testid="commission-due-form"
          style={{ display: "grid", gap: 8, minWidth: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            const day = String(new FormData(e.currentTarget).get("due_on") ?? "");
            if (day) void send("PATCH", base, { due_on: day }, "commission.dueSaved");
          }}
        >
          <DateInput locale={locale} name="due_on" label={tr("commission.dueOn")} readAs={tr("settings.readAs")} invalid={tr("settings.invalidDate")} defaultValue={commission.due_on} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button type="submit" size="sm" disabled={!hydrated || busy}>
              {tr("commission.save")}
            </Button>
            {cancel}
          </div>
        </form>
      )}
      <Refusal text={error} testId="commission-error" />
      </div>
      </Drawer>
      <Refusal text={form === null ? error : null} testId="commission-error" />
      {dialog}
      {unsavedDialog}
    </div>
  );
}
