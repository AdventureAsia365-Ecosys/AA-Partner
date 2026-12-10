"use client";
// web/app/(studio)/portal/_components/PlanningTab.tsx — T7 (tenant-facing), page title "Slate".
//
// AA-519 Việc 3 — this page used to open with a Quarter Plan preview/trip-table/finalize/history
// UI (AA-448, extended AA-469 Việc 2) ABOVE <SlateTab/>; Nghiệp's explicit call (AA-519 issue
// body) is that this was fully superseded by the Slate (AA-511) and should come out, not stay as
// dead/hidden code — removed here. See git history on this file (pre-AA-519) for that design's
// full record (API routes it called, the "edit after finalize" decision, etc.) if ever needed
// again. ReallocationSection below predates AA-511 too but was kept (scope decision posted to
// the AA-519 Linear comment before building) — not "Quarter Plan UI" in the narrow sense that
// changed here; confirmed still live (suggest_trip_reallocation() computes fresh each call, not
// dependent on the removed Preview/Finalize UI ever having run).
//
// AA-519 follow-up (same day, real-data audit posted to the Linear comment) — FeedbackSection
// (the "round 6" manual metric-entry + atom-weight rollup UI that used to render here) was
// REMOVED, not kept: confirmed genuinely dead via a real HTTP 404
// (`POST /v1/planning/metrics` against a real T9 `content_piece.piece_id` — the only kind of
// piece_id a real tenant ever has). Root cause has nothing to do with Slate/quarter — `services/
// acp_shared/content_metrics.py::record_metric_snapshot()`/`rollup_atom_weights()` query
// `acp_deliver.pieces` (N7/N8's OLD table, migration 094/096), never `acp_shared.content_piece`
// (T9's real table, migration 115) — a gap that predates AA-511 by weeks, from when AA-448's
// round-6 feedback loop was built against the wrong/older piece table and never reconciled when
// T9 shipped its own. Nghiệp's explicit call: remove the dead UI now rather than leave a feature
// tenants can see but can never successfully use; `content_metrics.py` itself is untouched — a
// real feedback loop, if built again, gets designed fresh against T9's actual schema, not patched
// onto the old one.
//
// AA-1240: the page sits in a StudioRoleGate (the Slate inside is gated too and stays silent); Apply / Reject of the
// reallocation are kit WriteOnly controls, Check (a read) stays.
//
// API this file still calls (via /api/tenant proxy -> Authorization: Bearer <cis_tenant_token>,
// api/routers/v1_planning.py — tenant_id always resolved from the JWT):
//   GET  /api/tenant/v1/planning/trip-reallocation/suggest?year=&quarter=
//   POST /api/tenant/v1/planning/trip-reallocation/confirm {year, quarter, accept}
// (<SlateTab/> itself calls GET /v1/slate + POST /v1/subjects/{id}/pick — see that file.)

import { useState, useCallback } from "react";
import { Badge, Button, K, Section, WriteOnly, useT } from "@/app/_kit";
import { StudioRoleGate } from "./StudioRoleGate";
import { tourNames } from "@/lib/studio/tourNames";
import { PLANNING_MESSAGES } from "./writer.messages";
// AA-511 — the Slate replaces SlotPickerPanel.tsx (Weekly Slots) on this render path. The old
// component/file is deliberately left in place, unused, per the epic's own "giữ code cũ, chỉ
// ngưng dùng, không xoá" rule — see docs/claude_audit/AA-511-step0-slate-investigation.md.
import SlateTab, { ARTICLE_CHANNELS, SOCIAL_CHANNELS } from "./SlateTab";

// AA-519 Việc 3 — the old Quarter Plan preview/trip-table/finalize/history UI that used to render
// ABOVE <SlateTab/> on this page is REMOVED here (not hidden — Nghiệp's explicit call, "đã thay
// thế hoàn toàn bởi Slate", AA-519 issue body). That UI's own types/components
// (YearQuarterPicker/PreviewPanel/HistorySection/ScoreCell/StatBlock/TripScore/QuarterPlanPayload/
// WeekLock/PreviewResponse/HistoryVersion*) are deleted along with it, not left as dead code — see
// git history (this file, pre-AA-519) to recover if ever needed. ReallocationSection below is
// KEPT (scope decision, posted to the AA-519 Linear comment before building this): not "Quarter
// Plan UI" in the narrow sense (no trip-selection table/preview/finalize), has its own card
// heading and stands independently — and confirmed still live via a real HTTP call (see this
// file's own top-of-file comment). FeedbackSection (was here too at first) was REMOVED in the
// AA-519 follow-up round — confirmed genuinely dead (real 404 against a real tenant piece_id),
// see top-of-file comment for the full root cause.

interface TripScore {
  trip_id: string;
  name: string;
  destination: string | null;
  score: number;
  runway_fit: number;
  richness: number;
  dfs_relevance_score: number;
  engagement_adjustment_score: number;
  forced: boolean;
  selected: boolean;
  reason: string;
}

interface QuarterPlanPayload {
  trip_ids: string[];
  forced_specials: string[];
  destination_shares: Record<string, number>;
  capacity_note: string | null;
  trip_scores: TripScore[];
}

interface ReallocationSuggestion {
  plan: QuarterPlanPayload;
  has_existing_plan: boolean;
  added: string[];
  removed: string[];
  unchanged: string[];
}

const now = new Date();
const DEFAULT_YEAR = now.getFullYear();
const DEFAULT_QUARTER = Math.floor(now.getMonth() / 3) + 1;

// AA-759 — one Slate, two Create pages: "social" (every Channel but blog, plus the trip-reallocation
// card — it is about the weekly social rhythm) and "article" (the blog Channel). The page title is
// the route's kit PageHeader now, so this component no longer renders its own h2.
export default function PlanningTab({ kind = "social" }: { kind?: "social" | "article" }) {
  const t = useT(PLANNING_MESSAGES);
  const article = kind === "article";
  return (
    <StudioRoleGate testId="planning-gate">
      <SlateTab
        channels={article ? ARTICLE_CHANNELS : SOCIAL_CHANNELS}
        title={article ? t("articleTopics") : t("socialTopics")}
        intro={article ? t("articleIntro") : t("socialIntro")}
      />

      {!article && <ReallocationSection defaultYear={DEFAULT_YEAR} defaultQuarter={DEFAULT_QUARTER} />}
    </StudioRoleGate>
  );
}

function TourList({ ids, scores }: { ids: string[]; scores: TripScore[] }) {
  const t = useT(PLANNING_MESSAGES);
  const { names, unnamed } = tourNames(ids, scores ?? []);
  const parts = unnamed ? [...names, t("otherTours", unnamed)] : names;
  return <span style={{ marginLeft: 8, color: K.muted, fontSize: 12 }}>{parts.join(", ")}</span>;
}

function ReallocationSection({ defaultYear, defaultQuarter }: { defaultYear: number; defaultQuarter: number }) {
  const nextQuarter = defaultQuarter === 4 ? 1 : defaultQuarter + 1;
  const nextYear = defaultQuarter === 4 ? defaultYear + 1 : defaultYear;
  const t = useT(PLANNING_MESSAGES);
  const [suggestion, setSuggestion] = useState<ReallocationSuggestion | null>(null);
  const [loading, setLoading] = useState(false);
  const [confirmStatus, setConfirmStatus] = useState<string | null>(null);

  const loadSuggestion = useCallback(() => {
    setLoading(true);
    setConfirmStatus(null);
    fetch(`/api/tenant/v1/planning/trip-reallocation/suggest?year=${nextYear}&quarter=${nextQuarter}`)
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setSuggestion(d))
      .catch(() => setSuggestion(null))
      .finally(() => setLoading(false));
  }, [nextYear, nextQuarter]);

  const confirm = useCallback((accept: boolean) => {
    setConfirmStatus(accept ? t("applying") : t("recording"));
    fetch("/api/tenant/v1/planning/trip-reallocation/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ year: nextYear, quarter: nextQuarter, accept }),
    })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(() => setConfirmStatus(accept ? t("applied") : t("rejectedDone")))
      .catch(() => setConfirmStatus(t("recordFailed")));
  }, [nextYear, nextQuarter, t]);

  return (
    <Section
      title={t("title", nextQuarter, nextYear)}
      actions={<Button variant="secondary" size="sm" onClick={loadSuggestion} disabled={loading}>
        {loading ? t("checking") : t("check")}
      </Button>}
    >
      <p style={{ fontSize: 12.5, color: K.muted, lineHeight: 1.6, margin: "0 0 14px" }}>
        {t("intro")}
      </p>
      {suggestion && (
        <div>
          {suggestion.added.length === 0 && suggestion.removed.length === 0 ? (
            <div style={{ fontSize: 12.5, color: K.muted }}>{t("noChange")}</div>
          ) : (
            <>
              {suggestion.added.length > 0 && (
                <div style={{ marginBottom: 8, fontSize: 12.5 }}>
                  <Badge tone="success">{t("add", suggestion.added.length)}</Badge>
                  <TourList ids={suggestion.added} scores={suggestion.plan.trip_scores} />
                </div>
              )}
              {suggestion.removed.length > 0 && (
                <div style={{ marginBottom: 12, fontSize: 12.5 }}>
                  <Badge tone="danger">{t("remove", suggestion.removed.length)}</Badge>
                  <TourList ids={suggestion.removed} scores={suggestion.plan.trip_scores} />
                </div>
              )}
              <WriteOnly>
                <div style={{ display: "flex", gap: 8 }}>
                  <Button variant="primary" size="sm" onClick={() => confirm(true)}>{t("apply")}</Button>
                  <Button variant="ghost" size="sm" onClick={() => confirm(false)}>{t("reject")}</Button>
                </div>
              </WriteOnly>
            </>
          )}
        </div>
      )}
      {confirmStatus && <div style={{ marginTop: 10, fontSize: 12, color: K.muted }}>{confirmStatus}</div>}
    </Section>
  );
}
