// web/app/(crm)/payments/page.tsx — A-10 Payments, Receivables (card CRM-23 slice 2; design v3 M7, WF-9): the
// agency's invoices by due date with a status filter (default: issued and not paid), overdue ones flagged, each linked
// to its trip, with what is still owed. Amounts are the client's sell amounts; every role reads (the API decides).
// Invoices are raised and payments recorded on the trip's Invoices card. Slice 3: the refund requests to act on.
// AA-957 S262 round 3: the kit DataTable (a card per invoice on a phone) and the kit underline tabs for the filter,
// as on /commissions (components/invoices/ReceivablesTable.tsx). AA-1334: refunds waiting for a decision come first, and
// the unpaid invoices split into aging tabs (?bucket=) with counts and what each group still owes per currency.
import { EmptyState, ErrorState, K, formatMoney, SPACE, TYPE } from "@/app/_kit";
import { ReceivableFilters, ReceivablesTable } from "@/components/invoices/ReceivablesTable";
import { RefundsPanel } from "@/components/invoices/RefundsPanel";
import { PageTitle } from "@/components/PageTitle";
import { ReadSection } from "@/components/ReadSection";
import { crmCall } from "@/lib/crmApi";
import { tabContext } from "@/lib/crmContext";
import { fmt, t, type MessageKey } from "@/lib/i18n";
import { owedTotals, STATUSES, type InvoiceStatus, type ReceivablesView, type RefundRequest } from "@/lib/invoices";
import { moneyLang } from "@/lib/money";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ status?: string; bucket?: string }> }) {
  const ctx = await tabContext("payments"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const { status: raw, bucket: rawBucket } = await searchParams;
  const status = STATUSES.includes(raw as InvoiceStatus) ? (raw as InvoiceStatus) : null;
  const wanted = !status && typeof rawBucket === "string" && /^[a-z0-9_]{1,20}$/.test(rawBucket) ? rawBucket : null;
  const list = (query?: Record<string, string>) =>
    crmCall<ReceivablesView>(ctx.cfg, session, "GET", "invoices", { query: query && new URLSearchParams(query) });
  const [first, refunds] = await Promise.all([
    list(status ? { status } : wanted ? { bucket: wanted } : undefined),
    crmCall<{ refund_requests: RefundRequest[] }>(ctx.cfg, session, "GET", "refund-requests"),
  ]);
  // A bookmarked group that is gone (the aging days changed) opens on every unpaid invoice.
  const view = !first.ok && wanted && first.status === 422 ? await list() : first;
  const tr = (key: string) => t(ctx.lang, key as MessageKey);
  if (!view.ok) return <ErrorState message={tr("error.api")} />;
  const { invoices, aging = [], counts, truncated } = view.data;
  const bucket = view.data.bucket ?? null;
  const owed = status ? [] : owedTotals(aging, bucket);
  return (
    // minmax(0, 1fr): the table's min width never stretches the page's grid (S254 lesson); room for the toast on a phone.
    <div data-testid="crm-payments" data-crm-toast-room="" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14, maxWidth: 1100 }}>
      <PageTitle title={tr("receivables.title")} subtitle={tr("receivables.subtitle")} />
      {/* AA-1221 (S300 audit batch 4): a failed refunds read says so (the panel used to vanish). */}
      <ReadSection result={refunds} what={tr("loadError.refunds")} testId="refunds-error">
        {(d) => <RefundsPanel refunds={d.refund_requests} role={ctx.role} lang={ctx.lang} locale={ctx.locale} />}
      </ReadSection>
      <h2 style={{ margin: `${SPACE.sm} 0 0`, fontSize: TYPE.h3, color: K.ink }}>{tr("money.receivables")}</h2>
      <ReceivableFilters status={status} bucket={bucket} aging={aging} counts={counts} lang={ctx.lang} />
      {owed.length > 0 && (
        <p data-testid="receivables-owed" style={{ margin: 0, fontSize: TYPE.small, color: K.ink, fontVariantNumeric: "tabular-nums" }}>
          {fmt(tr("money.aging.owed"), { amounts: owed.map((x) => formatMoney(x.amount, x.currency, moneyLang(ctx.locale))).join(" · ") })}
        </p>
      )}
      {invoices.length === 0 ? (
        <div data-testid="receivables-empty">
          <EmptyState title={tr(bucket ? "money.aging.empty" : status ? "receivables.emptyFilter" : "receivables.empty")} />
        </div>
      ) : (
        <ReceivablesTable invoices={invoices} lang={ctx.lang} locale={ctx.locale} timeZone={view.data.timezone ?? "UTC"} />
      )}
      {truncated && <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>{fmt(tr("money.aging.truncated"), { n: invoices.length })}</p>}
    </div>
  );
}
