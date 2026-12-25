// web/app/(crm)/aa-bookings/page.tsx — AA-1068 (crm-26): "My account with AA" (once "Bookings with AA"). The agency's AA bookings (its AA lines with
// a hold or booking: trip, status, the quoted B2B price and what AA invoiced, with a flag when AA billed a booking in full
// at another amount than the quotes of its lines; several lines of one proposal share one AA booking, so the invoiced
// amount is the booking's and the row says what the whole booking was quoted), AA's invoices to the agency (software fee and tours: status, total, balance, due day, overdue) and
// the billing status, with a banner while AA's credit status is warn / past due (new AA holds pause when past due).
// AA-1334 "My account with AA": a billing strip first (standing, what is owed, paid through), bookings default to the live
// ones (?status=cancelled|all for the rest), both lists on the kit table (components/finance/AaAccountTables.tsx).
// Read live from AA on every open (GET /aa-bookings); when AA cannot answer, the CRM's last copy is shown and the page
// says when it was read. Owner and agent only: the B2B price is the agency's AA cost (the API refuses the assistant).
import { Badge, Callout, EmptyState, ErrorState, K, KpiTile, Section, Tabs, formatMoney, SPACE, TYPE } from "@/app/_kit";
import { AaBookingsTable, AaInvoicesTable } from "@/components/finance/AaAccountTables";
import { PageTitle } from "@/components/PageTitle";
import { crmCall } from "@/lib/crmApi";
import { tabContext } from "@/lib/crmContext";
import { formatDate, type DateLocale } from "@/lib/dates";
import { AA_BOOKING_FILTERS, type AaBookingFilter, type AaBookingsView, canSeeMoney, filterAaBookings, owedToAa } from "@/lib/finance";
import { fmt, plural, t, type Lang, type MessageKey } from "@/lib/i18n";
import { serverContext } from "@/lib/serverContext";
import { moneyLang } from "@/lib/money";

export const dynamic = "force-dynamic";

const STANDING_TONE = { ok: "success", warn: "warning", past_due: "danger" } as const;

export default async function AaBookingsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const ctx = await tabContext("aa-bookings"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const tr = (key: string) => t(ctx.lang, key as MessageKey);
  if (!canSeeMoney(ctx.role)) {
    return (
      <div data-testid="crm-section-forbidden">
        <PageTitle title={tr("aaBookings.title")} />
        <EmptyState title={tr("section.forbidden.title")} description={tr("section.forbidden.body")} />
      </div>
    );
  }
  const { session } = await serverContext();
  if (!session) return null;
  const view = await crmCall<AaBookingsView>(ctx.cfg, session, "GET", "aa-bookings", { timeoutMs: 30_000 });
  if (!view.ok) return <ErrorState message={tr("error.api")} />;
  const v = view.data;
  const { locale } = ctx;
  const { status: raw } = await searchParams;
  const filter: AaBookingFilter = AA_BOOKING_FILTERS.includes(raw as AaBookingFilter) ? (raw as AaBookingFilter) : "active";
  const shown = filterAaBookings(v.bookings, filter);
  return (
    <div data-testid="crm-aa-bookings" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: 14, maxWidth: 1200 }}>
      <PageTitle title={tr("aaBookings.title")} subtitle={tr("aaBookings.subtitle")} />
      <BillingStrip v={v} lang={ctx.lang} locale={locale} />
      <CacheNote v={v} lang={ctx.lang} locale={locale} />
      <section data-testid="aa-bookings-table" style={{ display: "grid", gap: SPACE.md, minWidth: 0 }}>
        <h2 style={{ margin: `${SPACE.sm} 0 0`, fontSize: TYPE.h3, color: K.ink }}>{tr("aaBookings.bookings")}</h2>
        <Tabs
          variant="links"
          testId="aa-bookings-filters"
          ariaLabel={tr("money.aa.filter")}
          active={filter}
          tabs={AA_BOOKING_FILTERS.map((f) => ({
            key: f,
            label: tr(`money.aa.${f}`),
            href: f === "active" ? "/aa-bookings" : `/aa-bookings?status=${f}`,
            count: filterAaBookings(v.bookings, f).length,
          }))}
        />
        {shown.length === 0 ? (
          <EmptyState title={tr(v.bookings.length === 0 ? "aaBookings.none" : "money.aa.noneInFilter")} />
        ) : (
          <AaBookingsTable bookings={shown} lang={ctx.lang} locale={locale} />
        )}
      </section>
      <section data-testid="aa-invoices-table" style={{ display: "grid", gap: SPACE.md, minWidth: 0 }}>
        <h2 style={{ margin: `${SPACE.sm} 0 0`, fontSize: TYPE.h3, color: K.ink }}>{tr("aaBookings.invoices")}</h2>
        {v.invoices.length === 0 ? <EmptyState title={tr("aaBookings.noInvoices")} /> : <AaInvoicesTable invoices={v.invoices} lang={ctx.lang} locale={locale} />}
      </section>
    </div>
  );
}

type Part = { lang: Lang; locale: DateLocale };

/** Where the agency stands with AA: the standing, what is owed per currency, the software fee's day, what is overdue. */
function BillingStrip({ v, lang, locale }: Part & { v: AaBookingsView }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const standing = v.billing_status?.status ?? null;
  const paidThrough = v.billing_status?.paid_through;
  return (
      <Section title={tr("money.aa.status")} testId="aa-billing-strip" bodyStyle={{ display: "grid", gap: SPACE.md }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.md, alignItems: "center", fontSize: TYPE.small }}>
          <Badge tone={standing ? STANDING_TONE[standing] : "neutral"}>{tr(`money.aa.status.${standing ?? "unknown"}`)}</Badge>
          {v.billing_status?.holds_paused && <Badge tone="danger">{tr("money.aa.holdsPaused")}</Badge>}
          {paidThrough && <span style={{ color: K.muted }}>{fmt(tr("aaBookings.paidThrough"), { date: formatDate(paidThrough, locale) })}</span>}
        </div>
        {v.banner && <Banner banner={v.banner} lang={lang} locale={locale} />}
        <AccountTiles v={v} lang={lang} locale={locale} />
      </Section>
  );
}

function AccountTiles({ v, lang, locale }: Part & { v: AaBookingsView }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const money = (amount: string | null | undefined, cur: string) => formatMoney(amount, cur, moneyLang(locale));
  const overdue = v.invoices.filter((i) => i.overdue);
  const owed = owedToAa(v.invoices);
  return (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: SPACE.md }}>
          <KpiTile
            size="sm"
            testId="aa-owed"
            label={tr("money.aa.owed")}
            value={owed.amounts.map((a) => money(a.amount, a.currency)).join(" · ") || tr("money.aa.owedNothing")}
            hint={owed.open > 0 ? plural(lang, "money.aa.openInvoices", owed.open) : undefined}
          />
          <KpiTile size="sm" testId="aa-bookings-overdue" label={tr("agenda.aaOverdue")} value={String(overdue.length)} valueTone={overdue.length > 0 ? "danger" : undefined} />
          <KpiTile size="sm" testId="aa-bookings-mismatch" label={tr("aaBookings.mismatch")} value={String(v.mismatches)} valueTone={v.mismatches > 0 ? "warning" : undefined} />
        </div>
  );
}

function Banner({ banner, lang, locale }: Part & { banner: NonNullable<AaBookingsView["banner"]> }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const money = (amount: string | null | undefined, cur: string) => formatMoney(amount, cur, moneyLang(locale));
  return (
          <Callout
            testId="aa-billing-banner"
            role="status"
            tone={banner.level === "past_due" ? "danger" : "warning"}
            title={
              banner.level === "overdue"
                ? fmt(tr("aaBookings.banner.overdue"), { n: banner.overdue_invoices, days: banner.oldest_overdue_days })
                : tr(`aaBookings.banner.${banner.level}`)
            }
          >
            {banner.overdue_b2b.length > 0 && fmt(tr("aaBookings.banner.amount"), { amounts: banner.overdue_b2b.map((a) => money(a.amount, a.currency)).join(", ") })}
          </Callout>
  );
}

/** AA did not answer: which copy the page shows, and since when. */
function CacheNote({ v, lang, locale }: Part & { v: AaBookingsView }) {
  if (v.source !== "cache") return null;
  const text =
    v.booking_error === "aa_partner_not_active"
      ? t(lang, "aaBookings.source.notActive")
      : v.refreshed_at
        ? fmt(t(lang, "aaBookings.source.cache"), { when: formatDate(v.refreshed_at.slice(0, 10), locale) })
        : t(lang, "aaBookings.source.never");
  return (
    <p style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }} data-testid="aa-bookings-cache">
      {text}
    </p>
  );
}
