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
import type { DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { owedTotals, STATUSES, type InvoiceStatus, type ReceivablesView, type RefundRequest } from "@/lib/invoices";
import { moneyLang } from "@/lib/money";
import { serverContext } from "@/lib/serverContext";

export const dynamic = "force-dynamic";

/** One status or one aging bucket (?status= wins); an unknown value is no filter. */
function filterOf(status: string | undefined, bucket: string | undefined): { status: InvoiceStatus | null; bucket: string | null; query?: URLSearchParams } {
  if (STATUSES.includes(status as InvoiceStatus)) return { status: status as InvoiceStatus, bucket: null, query: new URLSearchParams({ status: status as string }) };
  if (typeof bucket === "string" && /^[a-z0-9_]{1,20}$/.test(bucket)) return { status: null, bucket, query: new URLSearchParams({ bucket }) };
  return { status: null, bucket: null };
}

function emptyKey(status: InvoiceStatus | null, bucket: string | null): MessageKey {
  if (bucket) return "money.aging.empty";
  return status ? "receivables.emptyFilter" : "receivables.empty";
}

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ status?: string; bucket?: string }> }) {
  const ctx = await tabContext("payments"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const { status: raw, bucket: rawBucket } = await searchParams;
  const { status, bucket: wanted, query } = filterOf(raw, rawBucket);
  const list = (query?: URLSearchParams) => crmCall<ReceivablesView>(ctx.cfg, session, "GET", "invoices", { query });
  const [first, refunds] = await Promise.all([
    list(query),
    crmCall<{ refund_requests: RefundRequest[] }>(ctx.cfg, session, "GET", "refund-requests"),
  ]);
  // A bookmarked group that is gone (the aging days changed) opens on every unpaid invoice.
  const view = !first.ok && wanted && first.status === 422 ? await list() : first;
  const tr = (key: string) => t(ctx.lang, key as MessageKey);
  if (!view.ok) return <ErrorState message={tr("error.api")} />;
  return (
    // minmax(0, 1fr): the table's min width never stretches the page's grid (S254 lesson); room for the toast on a phone.
    <div data-testid="crm-payments" data-crm-toast-room="" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14, maxWidth: 1100 }}>
      <PageTitle title={tr("receivables.title")} subtitle={tr("receivables.subtitle")} />
      {/* AA-1221 (S300 audit batch 4): a failed refunds read says so (the panel used to vanish). */}
      <ReadSection result={refunds} what={tr("loadError.refunds")} testId="refunds-error">
        {(d) => <RefundsPanel refunds={d.refund_requests} role={ctx.role} lang={ctx.lang} locale={ctx.locale} />}
      </ReadSection>
      <h2 style={{ margin: `${SPACE.sm} 0 0`, fontSize: TYPE.h3, color: K.ink }}>{tr("money.receivables")}</h2>
      <Receivables view={view.data} status={status} lang={ctx.lang} locale={ctx.locale} />
    </div>
  );
}

/** The tabs, what the open tab still owes per currency, and its invoices. */
function Receivables({ view, status, lang, locale }: { view: ReceivablesView; status: InvoiceStatus | null; lang: Lang; locale: DateLocale }) {
  const { invoices, aging = [], counts, truncated, bucket = null } = view;
  const owed = status ? [] : owedTotals(aging, bucket);
  return (
    <>
      <ReceivableFilters status={status} bucket={bucket} aging={aging} counts={counts} lang={lang} />
      {owed.length > 0 && (
        <p data-testid="receivables-owed" style={{ margin: 0, fontSize: TYPE.small, color: K.ink, fontVariantNumeric: "tabular-nums" }}>
          {fmt(t(lang, "money.aging.owed"), { amounts: owed.map((x) => formatMoney(x.amount, x.currency, moneyLang(locale))).join(" · ") })}
        </p>
      )}
      {invoices.length === 0 ? (
        <div data-testid="receivables-empty">
          <EmptyState title={t(lang, emptyKey(status, bucket))} />
        </div>
      ) : (
        <ReceivablesTable invoices={invoices} lang={lang} locale={locale} timeZone={view.timezone ?? "UTC"} />
      )}
      {truncated && <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>{fmt(t(lang, "money.aging.truncated"), { n: invoices.length })}</p>}
    </>
  );
}
