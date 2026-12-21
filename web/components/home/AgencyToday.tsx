"use client";
// web/components/home/AgencyToday.tsx — AA-1395 (root ADR 0025 d8): the role strip at the top of Home, the kit
// "Needs you now" block. The CRM rows come from GET /crm/v1/today, read on the server (lib/agencyToday.ts crmQueues);
// for a member with a Content studio seat, the studio rows (pieces ready to review and publish, pieces being written)
// are read here in the browser through the studio BFF (lib/agencyTodayStudio.ts), so a slow studio never holds Home;
// a studio viewer gets the ready pieces as a watch row only (they cannot review or publish). The assistant's strip
// says AA tours and prices are read only for them (the rest of their CRM work they do). Counts, times and links only:
// no amount, no name.
import { useEffect, useMemo, useState } from "react";
import { K, NeedsYouNow, SPACE, TYPE, type NeedsSource, type NeedsYouNowProps } from "@/app/_kit";
import { useDisplayZone } from "@/components/useDisplayZone";
import { crmQueues, stripOf, stripTitle, studioQueues, type TodayView } from "@/lib/agencyToday";
import { readStudioPieces, type StudioPieces } from "@/lib/agencyTodayStudio";
import { formatClock, type DateLocale } from "@/lib/dates";
import { t, type Lang } from "@/lib/i18n";

export interface AgencyTodayProps {
  view: TodayView | null;
  role: string;
  lang: Lang;
  /** The person's date locale (the chips' clock). */
  locale: DateLocale;
  /** The person holds a Content studio seat in this agency (lib/studioAccess.ts "yes"). */
  studioSeat: boolean;
  tenantId: string;
  /** When the page was built (ms), if the API did not answer. */
  builtAt: number;
}

type StudioRead = { state: "loading" } | { state: "ok"; read: StudioPieces; at: string } | { state: "error" };

/** The studio rows' read (a member with a studio seat only), with a retry. */
function useStudioRead(studioSeat: boolean, tenantId: string): { read: StudioRead; retry: () => void } {
  const [read, setRead] = useState<StudioRead>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!studioSeat) return;
    let live = true;
    void readStudioPieces(tenantId).then((got) => {
      if (live) setRead(got === null ? { state: "error" } : { state: "ok", read: got, at: new Date().toISOString() });
    });
    return () => {
      live = false;
    };
  }, [studioSeat, tenantId, attempt]);
  const retry = () => {
    setRead({ state: "loading" });
    setAttempt((n) => n + 1);
  };
  return { read, retry };
}

/** AA-1459: the one clock every source chip prints its checked-at time with: the agency's zone (the Today answer's
 *  `timezone`, else the browser's once hydrated, else UTC), labelled, so the CRM chip (rendered on the server) and the
 *  studio chip (read in the browser) show the same time for the same moment. */
export function sourceClock(locale: DateLocale, zone: string): NonNullable<NeedsYouNowProps["clock"]> {
  return (iso, now) => formatClock(iso, locale, zone, now);
}

/** The chips' clock for this Today answer (its agency zone; see sourceClock). */
function useSourceClock(view: TodayView | null, locale: DateLocale): NonNullable<NeedsYouNowProps["clock"]> {
  const zone = useDisplayZone(view?.timezone);
  return useMemo(() => sourceClock(locale, zone), [locale, zone]);
}

/** Where the rows came from: the CRM, and the Content studio for a member with a seat. */
function sourcesOf(view: TodayView | null, studio: StudioRead | null, retry: () => void, lang: Lang): NeedsSource[] {
  const crm: NeedsSource = { id: "crm", label: t(lang, "today.source.crm"), state: view ? "ok" : "error", checkedAt: view?.generated_at ?? null };
  if (!studio) return [crm];
  const at = studio.state === "ok" ? studio.at : null;
  return [crm, { id: "studio", label: t(lang, "today.source.studio"), state: studio.state, checkedAt: at, onRetry: retry }];
}

export function AgencyToday({ view, role, lang, locale, studioSeat, tenantId, builtAt }: AgencyTodayProps) {
  const { read: studio, retry } = useStudioRead(studioSeat, tenantId);
  const clock = useSourceClock(view, locale);
  const strip = view?.strip ?? stripOf(role);
  const generated = view ? Date.parse(view.generated_at) : NaN;
  const got = studioSeat && studio.state === "ok" ? studio.read : null;
  const rows = useMemo(
    () => [...crmQueues(view, lang), ...(studioSeat ? studioQueues(got?.pieces ?? null, lang, got?.role ?? null) : [])],
    [view, lang, studioSeat, got],
  );
  const sources = sourcesOf(view, studioSeat ? studio : null, retry, lang);
  return (
    <div data-testid="agency-today" data-strip={strip} style={{ display: "grid", gap: SPACE.sm, minWidth: 0 }}>
      <NeedsYouNow
        rows={rows}
        now={Number.isFinite(generated) ? generated : builtAt}
        sources={sources}
        clock={clock}
        title={stripTitle(strip, lang)}
        reserveRows={strip === "reader" ? 2 : 4}
        nextJob={{ label: t(lang, "today.nextJob"), href: "#what-you-sell" }}
        testId="agency-today-strip"
      />
      {strip === "reader" && (
        <p data-testid="agency-today-read-only" style={{ margin: 0, fontSize: TYPE.caption, color: K.muted }}>
          {t(lang, "today.readOnly")}
        </p>
      )}
    </div>
  );
}
