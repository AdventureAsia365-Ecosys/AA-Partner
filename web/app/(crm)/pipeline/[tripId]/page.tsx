// web/app/(crm)/pipeline/[tripId]/page.tsx — A-03 trip workspace, Slice 1 (AA-936): header with stage, waiting on and
// owner; the party (names; e-mail / phone only on a click, each click audited); tasks; notes; the inquiry answers
// (no identity values) and the activity. One "view" audit event per load (API). AA-937: the trip's documents
// (one list_view of the file names), companions and dates. AA-943 (CRM-15): the Traveller info panel reads
// GET /trips/{id}/stage2 (completeness with the missing codes, the planning form's pages, the F2 answers); the
// planning form's link opens on the first client host. AA-944 (CRM-16): the Bookings tab under the workspace
// (GET /trips/{id}/lines, money for owner / agent only; the supplier list for the add form). AA-945 (CRM-17): the
// Messages tab (the trip's conversations, the composer with saved replies, autosaved drafts, Undo, held messages).
// AA-958: e-mail threads stay in the Messages panel; SMS / WhatsApp threads go to the WhatsApp and SMS panel.
// AA-946 (CRM-18): the Proposal tab (GET /trips/{id}/lifecycle: proposals, payment schedule, portal progress; the
// booking terms versions from GET /agreements); its client links open on the first client host. AA-947 (CRM-19): AA
// lines in the Bookings tab; the Lost picker pre-selects the reason the AA lines suggest (lost_reason_hint). CRM-23
// slice 2: the Invoices card under the Proposal tab (GET /trips/{id}/invoices; due schedule rows from the lifecycle).
// AA-955 (CRM-25): the Signed documents panel (GET /trips/{id}/agreements: who signed, guardian, insurance choice,
// seal, the terms acceptances and the re-accept state, the signing log). AA-961 (CRM-30): the AA incident banner
// (GET /trips/{id}/incidents: open flags on the trip's departures, and those cleared in the last 14 days). S262
// (AA-957 live): a cancelled trip's Proposal and Invoices cards are read-only (no new payment, invoice or client link).
// S262 round 3: the trip is closed on every card (no new AA item, line, date, shared document, signature or proposal;
// messages stay open), and the cancel run closes every card at once (TripClosedProvider), not only the header.
// AA-959 (CRM-29a): the trip's automations under the workspace (its workflow runs, Apply a task list).
// AA-1027 F3: the AI draft card under the trip panel (GET settings/ai: the plan's ai_assist and the AI switch decide
// whether its Draft action works).
// AA-1068: the Money card (owner / agent only: GET /trips/{id}/pnl and the trip's supplier bills) under the invoices.
// AA-1070: the Travel panel (passport check, rooming list, vouchers, visas, server PDFs) under AA ground operations.
// AA-1329: five tabs (lib/tripTabs.ts). Overview: three column stacks (details + AI draft | tasks + tags + answers |
// notes + automations + history; the side cards go in `overviewCards`), then both message panels full width. Quote: the frame (tour, price) over the Proposal card.
// Bookings: the lines, AI supplier confirmations and AA ground operations. Money: invoices and the Money card.
// Travellers & documents: traveller info, the party, documents, the Travel panel and the signed documents. The AA
// incident banner stays above the tabs. ?tab= opens a tab (server render on it; the kit Tabs keep the URL in step).
import { notFound } from "next/navigation";
import { ErrorState } from "@/app/_kit";
import { TripIncidentBanner } from "@/components/duty/IncidentPanel";
import { InvoicesPanel } from "@/components/invoices/InvoicesPanel";
import { LinesPanel } from "@/components/ledger/LinesPanel";
import { MessagesPanel } from "@/components/mail/MessagesPanel";
import { TextMessagesPanel } from "@/components/messaging/TextMessagesPanel";
import { ProposalPanel } from "@/components/proposals/ProposalPanel";
import { TripAgreementsPanel } from "@/components/proposals/TripAgreementsPanel";
import { OpsReleasePanel } from "@/components/pipeline/OpsReleasePanel";
import { TripClosedProvider } from "@/components/pipeline/TripClosed";
import { TripPanel } from "@/components/pipeline/TripPanel";
import { TripQuoteFrame } from "@/components/pipeline/TripQuoteFrame";
import { AiDraftPanel } from "@/components/pipeline/AiDraftPanel";
import { TripAiSupplierCard } from "@/components/pipeline/TripAiSupplierCard";
import { TagBar } from "@/components/tags/TagBar";
import { TripWorkflows } from "@/components/workflows/TripWorkflows";
import { TripMoneyCard } from "@/components/finance/TripMoneyCard";
import { TripTravelPanel } from "@/components/travelOps/TripTravelPanel";
import { canSeeMoney, type SupplierBill, type TripPnl } from "@/lib/finance";
import type { AiSettings } from "@/lib/ai";
import type { DocumentRow } from "@/lib/clients";
import type { TripIncident } from "@/lib/duty";
import { ReadSection } from "@/components/ReadSection";
import { crmCall } from "@/lib/crmApi";
import { CURRENCIES_PATH, enabledFrom, type CurrenciesView } from "@/lib/currencies";
import type { PartnerList } from "@/lib/partners";
import { isTextChannel } from "@/lib/messaging";
import { crmContext } from "@/lib/crmContext";
import type { OpsReleaseView } from "@/lib/opsRelease";
import { t } from "@/lib/i18n";
import type { Invoice } from "@/lib/invoices";
import { serviceLines, type SuppliersView, type TripLines } from "@/lib/ledger";
import type { Conversation, SavedReply } from "@/lib/mail";
import { tripClosedForBilling, type Member, type Stage2View, type TripView } from "@/lib/pipeline";
import type { Agreement, LifecycleView, TripAgreements } from "@/lib/proposals";
import { serverContext } from "@/lib/serverContext";
import { TRIP_TAB_PARAM, tripTabFrom } from "@/lib/tripTabs";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function TripPage({
  params,
  searchParams,
}: {
  params: Promise<{ tripId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tripId } = await params;
  const initialTab = tripTabFrom((await searchParams)?.[TRIP_TAB_PARAM]);
  if (!UUID.test(tripId)) notFound();
  const ctx = await crmContext();
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  if (!session) return null;
  const tripQuery = new URLSearchParams({ trip_id: tripId });
  const [trip, members, docs, stage2, lines, suppliers, convs, replies, lifecycle, agreements, invoices, signed, incidents, ops, ai, partners, currencies] = await Promise.all([
    crmCall<TripView>(ctx.cfg, session, "GET", `trips/${tripId}`),
    crmCall<{ members: Member[] }>(ctx.cfg, session, "GET", "members"),
    crmCall<{ documents: DocumentRow[] }>(ctx.cfg, session, "GET", `trips/${tripId}/documents`),
    crmCall<Stage2View>(ctx.cfg, session, "GET", `trips/${tripId}/stage2`),
    crmCall<TripLines>(ctx.cfg, session, "GET", `trips/${tripId}/lines`),
    crmCall<SuppliersView>(ctx.cfg, session, "GET", "suppliers"),
    crmCall<{ conversations: Conversation[] }>(ctx.cfg, session, "GET", "conversations", { query: tripQuery }),
    crmCall<{ saved_replies: SavedReply[] }>(ctx.cfg, session, "GET", "saved-replies"),
    crmCall<LifecycleView>(ctx.cfg, session, "GET", `trips/${tripId}/lifecycle`),
    crmCall<{ agreements: Agreement[] }>(ctx.cfg, session, "GET", "agreements"),
    crmCall<{ invoices: Invoice[]; timezone?: string }>(ctx.cfg, session, "GET", `trips/${tripId}/invoices`),
    crmCall<TripAgreements>(ctx.cfg, session, "GET", `trips/${tripId}/agreements`),
    crmCall<{ incidents: TripIncident[] }>(ctx.cfg, session, "GET", `trips/${tripId}/incidents`),
    crmCall<OpsReleaseView>(ctx.cfg, session, "GET", `trips/${tripId}/ops-release`),
    crmCall<AiSettings>(ctx.cfg, session, "GET", "settings/ai"),
    crmCall<PartnerList>(ctx.cfg, session, "GET", "sales-partners"), // AA-1071: the trip's partner picker
    crmCall<CurrenciesView>(ctx.cfg, session, "GET", CURRENCIES_PATH), // AA-1191: the enabled currencies
  ]);
  // AA-1068: the Money card's reads only for a role that sees money (the API refuses the assistant anyway).
  const money = canSeeMoney(ctx.role)
    ? await Promise.all([
        crmCall<TripPnl>(ctx.cfg, session, "GET", `trips/${tripId}/pnl`),
        crmCall<{ bills: SupplierBill[] }>(ctx.cfg, session, "GET", "supplier-bills", { query: tripQuery }),
      ])
    : null;
  const [pnl, bills] = money ?? [null, null];
  const clientHost = ctx.cfg.clientHosts[0];
  // The agency's zone for times on the page (S262 AA-957: a time printed in the server's zone on the server and the
  // browser's in the browser failed hydration, and React's client re-render dropped the dark theme).
  const agencyZone = invoices.ok ? (invoices.data.timezone ?? "UTC") : "UTC";
  // AA-1355 (S307 finding): AA's hold ends show in the agency's zone, else the browser's (the panels read it after
  // hydration), never a bare UTC fallback.
  const holdZone = invoices.ok ? (invoices.data.timezone ?? null) : null;
  if (!trip.ok) {
    if (trip.status === 404) {
      return <ErrorState message={t(ctx.lang, "trip.notFound")} />;
    }
    return <ErrorState message={t(ctx.lang, "error.api")} />;
  }
  // S262 (C12 §2.7): a cancelled trip, or one whose cancellation waits for AA, bills the client no more.
  const closed = tripClosedForBilling(trip.data.trip.stage, trip.data.cancellation);
  return (
    <TripClosedProvider closed={closed}>
    <div style={{ display: "grid", gap: 16, minWidth: 0 }}>
    {/* AA-1221 (S300 audit batch 2 X-1): a failed section read says so instead of removing the section. */}
    <ReadSection result={incidents} what={t(ctx.lang, "loadError.incidents")} testId="trip-incidents-error">
      {(d) => <TripIncidentBanner incidents={d.incidents} lang={ctx.lang} locale={ctx.locale} />}
    </ReadSection>
    <TripPanel
      view={trip.data}
      members={members.ok ? members.data.members : []}
      role={ctx.role}
      lang={ctx.lang}
      locale={ctx.locale}
      documents={docs.ok ? docs.data.documents : []}
      serviceLines={serviceLines(lines)}
      stage2={stage2.ok ? stage2.data : null}
      clientOrigin={clientHost ? `https://${clientHost}` : null}
      lostHint={lines.ok ? (lines.data.lost_reason_hint ?? null) : null}
      timeZone={agencyZone}
      partners={partners.ok ? partners.data.items.map((p) => ({ id: p.sales_partner_id, name: p.name, active: p.status === "active" })) : null}
      initialTab={initialTab}
      overviewCards={{
        aiDraft: <AiDraftPanel tripId={tripId} settings={ai.ok ? ai.data : null} isOwner={ctx.role === "owner"} lang={ctx.lang} />,
        tags: <TagBar subject="trip" id={tripId} lang={ctx.lang} />,
        workflows: <TripWorkflows tripId={tripId} role={ctx.role} lang={ctx.lang} locale={ctx.locale} timeZone={agencyZone} />,
      }}
      slots={{
        overview: (
          <>
          {/* One read feeds both message panels: one error for both when it fails. */}
          <ReadSection result={convs} what={t(ctx.lang, "loadError.messages")} testId="trip-messages-error">
            {(d) => (
            <>
            <MessagesPanel
              tripId={tripId}
              conversations={d.conversations.filter((c) => !isTextChannel(c.channel))}
              savedReplies={replies.ok ? replies.data.saved_replies : []}
              lang={ctx.lang}
              locale={ctx.locale}
              closed={closed}
            />
            <TextMessagesPanel
              tripId={tripId}
              conversations={d.conversations.filter((c) => isTextChannel(c.channel))}
              lang={ctx.lang}
              locale={ctx.locale}
              closed={closed}
            />
            </>
            )}
          </ReadSection>
        </>
        ),
        quote: (
          <TripQuoteFrame lang={ctx.lang} fromAaTour={Boolean(trip.data.aa_source)}>
          <ReadSection result={lifecycle} what={t(ctx.lang, "loadError.proposal")} testId="trip-proposal-error">
            {(d) => (
            <ProposalPanel
              view={d}
              terms={agreements.ok ? agreements.data.agreements.filter((d) => d.kind === "booking_terms") : []}
              party={trip.data.party}
              role={ctx.role}
              lang={ctx.lang}
              locale={ctx.locale}
              clientOrigin={clientHost ? `https://${clientHost}` : null}
              timeZone={holdZone}
              closed={closed}
              currencies={enabledFrom(currencies)}
            />
            )}
          </ReadSection>
          </TripQuoteFrame>
        ),
        bookings: (
          <>
          <ReadSection result={lines} what={t(ctx.lang, "loadError.lines")} testId="trip-lines-error">
            {(d) => (
            <LinesPanel
              tripId={tripId}
              view={d}
              suppliers={suppliers.ok ? suppliers.data.suppliers : []}
              role={ctx.role}
              lang={ctx.lang}
              locale={ctx.locale}
              timeZone={holdZone}
              closed={closed}
            />
            )}
          </ReadSection>
          {/* AA-965 R10: AI reads a flight / insurance / visa / transfer / fee supplier's confirmation (never an AA line). */}
          <TripAiSupplierCard tripId={tripId} ai={ai} lines={lines} suppliers={suppliers} lang={ctx.lang} closed={closed} />
          <ReadSection result={ops} what={t(ctx.lang, "loadError.opsRelease")} testId="trip-ops-error">
            {(d) => <OpsReleasePanel tripId={tripId} view={d} lang={ctx.lang} locale={ctx.locale} canOpenAccessLog={ctx.role === "owner"} />}
          </ReadSection>
        </>
        ),
        money: (
          <>
          <ReadSection result={invoices} what={t(ctx.lang, "loadError.invoices")} testId="trip-invoices-error">
            {(d) => (
            <InvoicesPanel
              tripId={tripId}
              invoices={d.invoices}
              schedule={lifecycle.ok ? lifecycle.data.schedule : []}
              role={ctx.role}
              lang={ctx.lang}
              locale={ctx.locale}
              timeZone={d.timezone ?? "UTC"}
              closed={closed}
              client={trip.data.party.find((p) => p.role === "lead")?.display_name ?? null}
            />
            )}
          </ReadSection>
          <ReadSection result={pnl} what={t(ctx.lang, "loadError.money")} testId="trip-money-error">
            {(d) => (
            <TripMoneyCard
              tripId={tripId}
              pnl={d}
              bills={bills?.ok ? bills.data.bills : []}
              lines={lines.ok ? lines.data.lines : []}
              lang={ctx.lang}
              locale={ctx.locale}
              closed={closed}
            />
            )}
          </ReadSection>
        </>
        ),
        travellers: (
          <>
          <TripTravelPanel tripId={tripId} lang={ctx.lang} locale={ctx.locale} closed={closed} />
          <ReadSection result={signed} what={t(ctx.lang, "loadError.signed")} testId="trip-signed-error">
            {(d) => <TripAgreementsPanel view={d} party={trip.data.party} lang={ctx.lang} locale={ctx.locale} closed={closed} />}
          </ReadSection>
        </>
        ),
      }}
    />
    </div>
    </TripClosedProvider>
  );
}
