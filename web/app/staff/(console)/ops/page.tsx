// web/app/staff/(console)/ops/page.tsx — S-02 board (AA-1019; API GET /crm/staff/v1/ops-releases, group crm-ops) and
// AA-1144 the agencies' open requests for extra hotel nights (GET /crm/staff/v1/aa-extra-nights).
// One `ops_release_list` event per agency listed is written by the API (the agencies see "AA ops listed ...").
import { ErrorState } from "@/app/_kit";
import { PageTitle } from "@/components/PageTitle";
import { AnchorSection } from "@/components/staff/AnchorSection";
import { ExtraNightsBoard, type StaffExtraNight } from "@/components/staff/ExtraNightsBoard";
import { OpsBoard } from "@/components/staff/OpsBoard";
import { fmt, t, type Lang } from "@/lib/i18n";
import { staffCall } from "@/lib/staffApi";
import { boardDays, boardQuery, boardView, refusalKey, type Board } from "@/lib/staffConsole";
import { staffContext } from "@/lib/staffContext";

export const dynamic = "force-dynamic";

type BoardResult = Awaited<ReturnType<typeof staffCall<Board>>>;

/** AA-1341: the windows are platform settings: without `days` the API opens the default; a window it refuses (422)
 *  falls back to it. */
async function readBoard(read: (days: number | null) => Promise<BoardResult>, days: number | null): Promise<BoardResult> {
  const first = await read(days);
  return !first.ok && days !== null && first.status === 422 ? read(null) : first;
}

/** The subtitle names the deletion rule the API sends (no number of the page's own). */
function boardSubtitle(res: BoardResult, lang: Lang): string | undefined {
  const days = res.ok ? res.data.retention_days : undefined;
  return days === undefined ? undefined : fmt(t(lang, "staff.ops.subtitle"), { days });
}

export default async function StaffOpsPage({ searchParams }: { searchParams: Promise<{ days?: string | string[]; view?: string | string[] }> }) {
  const { days: raw, view: rawView } = await searchParams;
  const { cfg, session, lang, locale } = await staffContext();
  const view = boardView(rawView); // AA-1340: what one row of Today counts; it has its own window
  const days = view ? null : boardDays(raw);
  if (!session || !session.groups.includes("crm-ops")) {
    const title = <PageTitle title={t(lang, "staff.ops.title")} />;
    return (
      <>
        {title}
        <ErrorState message={t(lang, "staff.noAccess")} />
      </>
    );
  }
  const res = await readBoard((d) =>
    staffCall<Board>(cfg, session, "GET", "ops-releases", { query: boardQuery(view, d) }), days);
  const title = <PageTitle title={t(lang, "staff.ops.title")} subtitle={boardSubtitle(res, lang)} />;
  // AA-1144 (B11): the agencies' open requests for extra hotel nights, under the board (its own error line).
  const nights = await staffCall<{ items: StaffExtraNight[] }>(cfg, session, "GET", "aa-extra-nights");
  return (
    <>
      {title}
      {res.ok ? (
        <OpsBoard board={res.data} days={res.data.horizon_days} lang={lang} locale={locale} />
      ) : (
        <ErrorState message={t(lang, res.status === 0 || res.status >= 500 ? "staff.error.api" : refusalKey(res.detail))} />
      )}
      <AnchorSection id="extra-nights">
        {nights.ok ? (
          <ExtraNightsBoard items={nights.data.items} lang={lang} locale={locale} />
        ) : (
          <ErrorState message={t(lang, "staff.extraNights.error")} />
        )}
      </AnchorSection>
    </>
  );
}
