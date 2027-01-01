// web/components/settings/DataHubCards.tsx — Settings > Data and privacy: one card per page under it (AA-1336), with the
// number or state of its content (lib/dataHub.ts). A card whose read failed is an error with Retry, never a 0; a card of
// the owner's reads as such for the other roles, whose page makes no call for it. Server component.
import { KpiTile, SPACE } from "@/app/_kit";
import { LoadErrorRefresh } from "@/components/LoadErrorRefresh";
import type { ApiResult } from "@/lib/crmApi";
import { DATA_PAGES, type DataCard, exportsCard, requestsCard, rulesCard, trashCard } from "@/lib/dataHub";
import type { DateLocale } from "@/lib/dates";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import type { LifecycleView, TrashPage } from "@/lib/lifecycle";
import type { ExportsView, RequestsView } from "@/lib/portability";

export interface HubReads {
  lifecycle: ApiResult<LifecycleView>;
  trash: ApiResult<TrashPage>;
  /** Null for the roles that may not read them (no call was made). */
  requests: ApiResult<RequestsView> | null;
  exports: ApiResult<ExportsView> | null;
}

function Card<T>({ page, result, what, card, lang }: {
  page: "requests" | "trash" | "exports" | "rules";
  result: ApiResult<T> | null;
  what: MessageKey;
  card: (data: T) => DataCard;
  lang: Lang;
}) {
  const testId = `data-card-${page}`;
  if (result && !result.ok) return <LoadErrorRefresh what={t(lang, what)} testId={`${testId}-error`} />;
  const shown = result ? card(result.data) : { value: null, hint: t(lang, "dataHub.ownerOnly"), tone: undefined };
  return (
    <KpiTile
      label={t(lang, `dataHub.${page}.card`)}
      value={shown.value}
      hint={shown.hint}
      hintTone={shown.tone}
      tone={shown.tone}
      reserveHint
      size="sm"
      href={DATA_PAGES[page]}
      testId={testId}
    />
  );
}

export function DataHubCards({ reads, now, lang, locale }: { reads: HubReads; now: string; lang: Lang; locale: DateLocale }) {
  const dryRun = reads.lifecycle.ok ? reads.lifecycle.data.deletion_dry_run : null;
  return (
    <section
      aria-label={t(lang, "dataHub.cards")}
      data-testid="data-cards"
      style={{ display: "grid", gap: SPACE.md, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))" }}
    >
      <Card page="requests" result={reads.requests} what="loadError.dataRequests" card={(d) => requestsCard(d, lang, locale)} lang={lang} />
      <Card page="trash" result={reads.trash} what="loadError.trash" card={(d) => trashCard(d, dryRun, now, lang, locale)} lang={lang} />
      <Card page="exports" result={reads.exports} what="loadError.dataExports" card={(d) => exportsCard(d, lang, locale)} lang={lang} />
      <Card page="rules" result={reads.lifecycle} what="loadError.dataRules" card={(d) => rulesCard(d, lang)} lang={lang} />
    </section>
  );
}
