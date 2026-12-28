// web/app/(crm)/pipeline/page.tsx — A-02 Pipeline, the board (AA-936, card CRM-08; design v3 WF-1, ui-mockups
// "Pipeline"). AA-1262: the header's "New trip" drawer creates a trip from a call, a visit or a message. The API decrypts the lead's display name only and writes one list_view audit event per load; cards
// never show margin, e-mail or phone. Filters are links (?waiting_on=…&owner=me), so the page stays a server render.
import Link from "next/link";
import { EmptyState, ErrorState } from "@/app/_kit";
import { BoardView } from "@/components/pipeline/BoardView";
import { NewTripDrawer } from "@/components/pipeline/NewTripDrawer";
import { CoveragePanel } from "@/components/tags/CoveragePanel";
import { PageTitle } from "@/components/PageTitle";
import { ReadSection } from "@/components/ReadSection";
import type { WebConfig } from "@/lib/config";
import { crmCall } from "@/lib/crmApi";
import { tabContext } from "@/lib/crmContext";
import { canSeeMoney } from "@/lib/finance";
import { dictionary, t } from "@/lib/i18n";
import { parseFilter, type Board } from "@/lib/pipeline";
import { serverContext } from "@/lib/serverContext";
import type { Session } from "@/lib/session";
import { canBulkTag, type Coverage } from "@/lib/tags";

export const dynamic = "force-dynamic";

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await tabContext("pipeline"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  const filter = parseFilter(await searchParams);
  const query = new URLSearchParams();
  if (filter.waiting_on) query.set("waiting_on", filter.waiting_on);
  if (filter.owner === "me") query.set("owner", "me");
  if (filter.issue) query.set("issue", filter.issue);
  const { res, coverage, builtAt } = await boardReads(ctx.cfg, session, query);
  const { lang } = ctx;
  return (
    <div data-testid="crm-pipeline" style={{ display: "grid", gap: 14, minWidth: 0 }}>
      {/* AA-1262: "New trip" is the page's primary action (a phone or walk-in inquiry goes straight in). */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start", justifyContent: "space-between" }}>
        <PageTitle title={t(lang, "pipeline.title")} subtitle={t(lang, "pipeline.subtitle")} />
        {session && <NewTripDrawer lang={lang} />}
      </div>
      {!res || !res.ok ? (
        <ErrorState message={t(lang, "pipeline.error")} />
      ) : res.data.total === 0 && !filter.waiting_on && filter.owner === "anyone" && !filter.issue ? (
        <EmptyState
          title={t(lang, "section.pipeline.title")}
          description={t(lang, "section.pipeline.body")}
          action={<Link href="/settings/forms">{t(lang, "pipeline.formLink")}</Link>}
        />
      ) : (
        <>
          <BoardView board={res.data} lang={lang} locale={ctx.locale} dict={dictionary(lang)} builtAt={builtAt}
            coverage={coverage?.ok ? coverage.data : null} canTag={canBulkTag(ctx.role)}
            money={canSeeMoney(ctx.role)} view={filter.view} />
          {/* AA-1221: the panel only when a rule misses trips; a failed coverage read says so instead of hiding it. */}
          <ReadSection result={coverage} what={t(lang, "loadError.coverage")} testId="pipeline-coverage-error">
            {(d) => d.rules.length > 0 && <CoveragePanel role={ctx.role} lang={lang} initial={d} />}
          </ReadSection>
        </>
      )}
    </div>
  );
}

/** The board, the automations each trip is missing (AA-960, R30: the card badge and the panel under the board) and the
 *  time they were read. No session: nothing. */
async function boardReads(cfg: WebConfig, session: Session | null, query: URLSearchParams) {
  const builtAt = Date.now();
  if (!session) return { res: null, coverage: null, builtAt };
  const [res, coverage] = await Promise.all([
    crmCall<Board>(cfg, session, "GET", "pipeline", { query }),
    crmCall<Coverage>(cfg, session, "GET", "workflows/coverage"),
  ]);
  return { res, coverage, builtAt };
}
