"use client";
// web/components/partners/PartnerCommissionsTable.tsx — AA-1071 (crm-056): what the agency owes its sales partners,
// one row per booked trip and partner, on the kit DataTable (a card per row on a phone): the trip's title (a
// link to it; its short reference when the API sends none), the partner, the basis and the amount (with its base-currency amount), the status with its due or
// paid date. The owner approves (the API recalculates first), sends back to approval, marks paid (date + own
// reference) or cancels; an agent reads only. Success in a page toast, a refusal on the row.
import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, DataTable, DateField, Drawer, Field, Input, K, RowMenu, useHydrated, useToast, formatMoney, SPACE, TYPE } from "@/app/_kit";
import { Refusal } from "@/components/Refusal";
import { useConfirm } from "@/components/useConfirm";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { type DateLocale, formatDate } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { commissionActions, type PartnerCommission, partnerErrorKey, STATUS_TONE } from "@/lib/partners";
import { moneyLang } from "@/lib/money";

const small: React.CSSProperties = { display: "block", fontSize: 12, color: K.muted, overflowWrap: "anywhere" };

/** The trip by its title; its short reference when the API sends none. */
function tripName(c: PartnerCommission): string {
  return c.trip_title ?? c.trip_ref;
}

const today = () => new Date().toISOString().slice(0, 10);

/** The "Mark paid" drawer of one commission: the date and the agency's reference, new each time it opens; it asks before
 *  it drops them (AA-1238). */
function usePayoutForm(saving: boolean) {
  const [paying, setPaying] = useState(false);
  const [startOn, setStartOn] = useState(today); // the date filled in when the drawer opened
  const [paidOn, setPaidOn] = useState(startOn);
  const [ref, setRef] = useState("");
  const { ifClean, unsavedDialog } = useUnsavedClose(ref !== "" || paidOn !== startOn, { saving, open: paying });
  function start() {
    const day = today();
    setStartOn(day);
    setPaidOn(day);
    setRef("");
    setPaying(true);
  }
  const done = () => setPaying(false);
  return { paying, paidOn, setPaidOn, ref, setRef, start, done, close: () => ifClean(done), unsavedDialog };
}

function Actions({ c, lang, locale, partner }: { c: PartnerCommission; lang: Lang; locale: DateLocale; partner: string }) {
  const router = useRouter();
  const hydrated = useHydrated();
  const toast = useToast();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trip = tripName(c);
  const base = `partner-commissions/${c.partner_commission_id}`;
  const { confirm, dialog } = useConfirm();
  const payout = usePayoutForm(busy);

  function openPay() {
    setError(null);
    payout.start();
  }

  // AA-1218: approve, send back and cancel name the amount, the partner and the trip before they post.
  async function confirmed(action: "approve" | "unapprove" | "cancel", done: MessageKey) {
    const vars = { amount: formatMoney(c.amount, c.currency, moneyLang(locale)), partner: partner || "-", trip };
    const ok = await confirm({
      title: fmt(tr(`partners.confirm.${action}Title`), vars),
      body: fmt(tr(`partners.confirm.${action}Body`), vars),
      confirmLabel: tr(action === "approve" ? "partners.approve" : action === "unapprove" ? "partners.unapprove" : "partners.cancelCommission"),
      destructive: action === "cancel",
      testId: `partner-commission-${action}-confirm`,
    });
    if (ok === null) return;
    await send(action, undefined, done);
  }

  async function send(action: string, body: unknown, done: MessageKey) {
    setBusy(true);
    setError(null);
    const res = await bffSend("POST", `${base}/${action}`, body);
    setBusy(false);
    if (!res.ok) {
      setError(tr(partnerErrorKey(res.detail)));
      return;
    }
    toast.success(tr(done));
    payout.done();
    router.refresh();
  }

  // AA-1334: money that left the agency is recorded for good, so "paid" names the amount, the partner and the trip too.
  async function pay() {
    const vars = { amount: formatMoney(c.amount, c.currency, moneyLang(locale)), partner: partner || "-", trip, date: formatDate(payout.paidOn, locale) };
    const ok = await confirm({
      title: fmt(tr("money.partner.payTitle"), vars),
      body: fmt(tr("money.partner.payBody"), vars),
      confirmLabel: tr("partners.pay"),
      testId: "partner-commission-pay-confirm",
    });
    if (ok !== null) await send("pay", { paid_on: payout.paidOn, reference: payout.ref.trim() || null }, "partners.paid");
  }

  const actions = commissionActions(c.status);
  if (actions.length === 0) return null;
  return (
    <span data-testid="partner-commission-actions" style={{ display: "grid", gap: 6, minWidth: 0 }}>
      <span style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap", alignItems: "center" }}>
        {actions.includes("approve") && (
          <Button size="sm" disabled={!hydrated || busy} onClick={() => void confirmed("approve", "partners.approved")} testId="partner-commission-approve">
            {tr("partners.approve")}
          </Button>
        )}
        {actions.includes("pay") && (
          <Button
            size="sm"
            disabled={!hydrated || busy}
            onClick={openPay}
            testId="partner-commission-pay"
          >
            {tr("partners.pay")}
          </Button>
        )}
        <RowMenu
          label={`${tr("money.more")}: ${partner}, ${trip}`}
          testId="partner-commission-menu"
          items={[
            ...(actions.includes("unapprove") ? [{ label: tr("partners.unapprove"), disabled: busy, onSelect: () => void confirmed("unapprove", "partners.unapproved") }] : []),
            ...(actions.includes("cancel") ? [{ label: tr("partners.cancelCommission"), danger: true, disabled: busy, onSelect: () => void confirmed("cancel", "partners.cancelled") }] : []),
          ]}
        />
      </span>
      <Drawer
        open={payout.paying}
        onClose={payout.close}
        title={tr("partners.pay")}
        width={420}
        testId="partner-pay-drawer"
        footer={
          <span style={{ display: "flex", gap: SPACE.sm, flexWrap: "wrap" }}>
            <Button size="sm" disabled={busy || !payout.paidOn} onClick={() => void pay()}>
              {tr("partners.pay")}
            </Button>
            <Button size="sm" variant="ghost" onClick={payout.close}>
              {tr("partners.form.cancel")}
            </Button>
          </span>
        }
      >
        <div style={{ display: "grid", gap: SPACE.lg, minWidth: 0, fontSize: TYPE.small }}>
          <p style={{ margin: 0, overflowWrap: "anywhere" }}>
            <strong>{partner}</strong> · {trip} · {formatMoney(c.amount, c.currency, moneyLang(locale))}
          </p>
          <Field label={tr("partners.payDate")}>
            <DateField size="sm" value={payout.paidOn} onChange={payout.setPaidOn} />
          </Field>
          <Field label={tr("partners.payRef")}>
            <Input size="sm" value={payout.ref} maxLength={120} onChange={(e) => payout.setRef(e.target.value)} />
          </Field>
          <Refusal text={error} testId="partner-commission-error" />
        </div>
      </Drawer>
      <Refusal text={payout.paying ? null : error} testId="partner-commission-error" />
      {dialog}
      {payout.unsavedDialog}
    </span>
  );
}

export function PartnerCommissionsTable({
  items,
  names,
  owner,
  lang,
  locale,
}: {
  items: PartnerCommission[];
  names: Record<string, string>;
  owner: boolean;
  lang: Lang;
  locale: DateLocale;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const money = (amount: string | null | undefined, currency: string) => formatMoney(amount, currency, moneyLang(locale));
  const columns: ColumnDef<PartnerCommission, unknown>[] = [
    {
      id: "trip",
      header: tr("partners.col.trip"),
      accessorFn: (c) => c.start_date ?? "",
      cell: ({ row }) => (
        <span data-testid="partner-commission-row" data-status={row.original.status} style={{ display: "block", minWidth: 0, overflowWrap: "anywhere" }}>
          <Link href={`/pipeline/${row.original.trip_id}`}>{tripName(row.original)}</Link>
          <span style={small}>{names[row.original.sales_partner_id] ?? ""}</span>
          {row.original.start_date && <span style={small}>{formatDate(row.original.start_date, locale)}</span>}
        </span>
      ),
    },
    {
      id: "amount",
      header: tr("partners.col.amount"),
      enableSorting: false,
      cell: ({ row }) => {
        const c = row.original;
        const basis =
          c.basis === "pax"
            ? fmt(tr("partners.paxShown"), { n: c.pax ?? 0, rate: money(c.rate, c.currency) })
            : fmt(tr("partners.basisShown"), { rate: `${Number(c.rate)}%`, basis: money(c.basis_amount, c.basis === "margin" ? (c.base_currency ?? c.currency) : c.currency) });
        return (
          <span style={{ display: "block", minWidth: 0 }}>
            <strong>{money(c.amount, c.currency)}</strong>
            <span style={small}>{basis}</span>
            {c.amount_base && c.base_currency && c.base_currency !== c.currency && <span style={small}>{money(c.amount_base, c.base_currency)}</span>}
          </span>
        );
      },
    },
    {
      id: "status",
      header: tr("partners.col.status"),
      accessorFn: (c) => c.due_on ?? "",
      cell: ({ row }) => {
        const c = row.original;
        return (
          <span style={{ display: "grid", gap: 4, justifyItems: "start", minWidth: 0 }}>
            <Badge tone={c.overdue ? "danger" : STATUS_TONE[c.status]}>{tr(c.overdue ? "partners.overdue" : `partners.pcStatus.${c.status}`)}</Badge>
            {c.status === "paid" && c.paid_on && <span style={small}>{fmt(tr("partners.paidOn"), { date: formatDate(c.paid_on, locale) })}</span>}
            {c.payout_ref && <span style={small}>{fmt(tr("partners.paidRef"), { ref: c.payout_ref })}</span>}
            {c.status !== "paid" && c.status !== "cancelled" && c.due_on && <span style={small}>{fmt(tr("partners.dueOn"), { date: formatDate(c.due_on, locale) })}</span>}
            {c.cancel_reason && <span style={small}>{tr(`partners.cancelReason.${c.cancel_reason}`)}</span>}
          </span>
        );
      },
    },
    ...(owner
      ? ([
          {
            id: "actions",
            header: tr("partners.col.actions"),
            enableSorting: false,
            cell: ({ row }) => <Actions c={row.original} lang={lang} locale={locale} partner={names[row.original.sales_partner_id] ?? ""} />,
          },
        ] satisfies ColumnDef<PartnerCommission, unknown>[])
      : []),
  ];
  return <DataTable tableId="partner-commissions" data={items} columns={columns} getRowId={(c) => c.partner_commission_id} paginate={false} searchable={false} columnPicker={false} caption={tr("partners.commissions")} tableMinWidth={560} />;
}
