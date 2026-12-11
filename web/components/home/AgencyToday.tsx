"use client";
// web/components/home/AgencyToday.tsx — AA-1395 (root ADR 0025 d8): the role strip at the top of Home, the kit
// "Needs you now" block. The CRM rows come from GET /crm/v1/today, read on the server (lib/agencyToday.ts crmQueues);
// for a member with a Content studio seat, the studio rows (pieces ready to review and publish, pieces being written)
// are read here in the browser through the studio BFF (lib/agencyTodayStudio.ts), so a slow studio never holds Home.
// The assistant's strip says it is read only. Counts, times and links only: no amount, no name.
import { useEffect, useMemo, useState } from "react";
import { K, NeedsYouNow, SPACE, TYPE, type NeedsSource } from "@/app/_kit";
import { crmQueues, stripOf, stripTitle, studioQueues, type StudioPieceLike, type TodayView } from "@/lib/agencyToday";
import { readStudioPieces } from "@/lib/agencyTodayStudio";
import { t, type Lang } from "@/lib/i18n";

export interface AgencyTodayProps {
  view: TodayView | null;
  role: string;
  lang: Lang;
  /** The person holds a Content studio seat in this agency (lib/studioAccess.ts "yes"). */
  studioSeat: boolean;
  tenantId: string;
  /** When the page was built (ms), if the API did not answer. */
  builtAt: number;
}

type StudioRead = { state: "loading" } | { state: "ok"; pieces: StudioPieceLike[]; at: string } | { state: "error" };

export function AgencyToday({ view, role, lang, studioSeat, tenantId, builtAt }: AgencyTodayProps) {
  const [studio, setStudio] = useState<StudioRead>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!studioSeat) return;
    let live = true;
    void readStudioPieces(tenantId).then((pieces) => {
      if (!live) return;
      setStudio(pieces === null ? { state: "error" } : { state: "ok", pieces, at: new Date().toISOString() });
    });
    return () => {
      live = false;
    };
  }, [studioSeat, tenantId, attempt]);

  const strip = view?.strip ?? stripOf(role);
  const now = view ? Date.parse(view.generated_at) : builtAt;
  const rows = useMemo(
    () => [...crmQueues(view, lang), ...(studioSeat ? studioQueues(studio.state === "ok" ? studio.pieces : null, lang) : [])],
    [view, lang, studioSeat, studio],
  );
  const sources: NeedsSource[] = [
    { id: "crm", label: t(lang, "today.source.crm"), state: view ? "ok" : "error", checkedAt: view?.generated_at ?? null },
  ];
  if (studioSeat) {
    sources.push({
      id: "studio",
      label: t(lang, "today.source.studio"),
      state: studio.state,
      checkedAt: studio.state === "ok" ? studio.at : null,
      onRetry: () => {
        setStudio({ state: "loading" });
        setAttempt((n) => n + 1);
      },
    });
  }
  return (
    <div data-testid="agency-today" data-strip={strip} style={{ display: "grid", gap: SPACE.sm, minWidth: 0 }}>
      <NeedsYouNow
        rows={rows}
        now={Number.isFinite(now) ? now : builtAt}
        sources={sources}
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
