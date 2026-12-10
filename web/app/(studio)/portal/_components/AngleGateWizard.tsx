"use client";
// web/app/(studio)/portal/_components/AngleGateWizard.tsx — AA-449 (T8 Angle Gate) + AA-450 (T9 Write
// + T10-inline quality check), ONE continuous wizard, Goal -> Angle -> Write.
// AA-1240: every step writes, so the wizard sits in a StudioRoleGate (fields disabled) and its Generate / Write / Change
// angle / Retry / Start over buttons are kit WriteOnly controls: a viewer reads a request, never starts one.
//
// AA-564 Nhóm 4.2 (2026-09-08) — extracted out of AngleGateTab.tsx (which is now a thin wrapper,
// see that file) so SlateTab.tsx can render this SAME wizard embedded inline under a Subject row
// (accordion, one row expanded at a time) instead of only as the standalone /portal/create/write
// page. Two behavior differences from the original, both gated on `embedded`:
//   - `requestId` is a prop instead of read from useSearchParams() directly (the standalone page
//     wrapper still reads the query param — see AngleGateTab.tsx — and passes it down).
//   - `reset()` ("Start over") called `onReset?.()` to collapse the row instead of
//     `router.push("/portal/create/write")` when embedded (AA-668 removed both: the Writer panel
//     has no "Start over", closing the panel is the way out).
// Everything else (the full state machine, every fetch call, every card) is unchanged from the
// pre-4.2 AngleGateTab.tsx — this is a mechanical extraction, not a rewrite.
//
// AA-668 (S237) — `embedded` now means "inside the Writer panel" (WriterPanel.tsx, a kit Drawer
// opened from the Slate) instead of the inline accordion under a Subject row. In that mode the
// panel owns the context header (so SubjectHeader is hidden), the close action (so there is no
// "Start over" button — closing the panel leaves the request and any running write alone) and
// the finished-piece view + actions (so the "Content ready" line and WriteDonePopup are not
// rendered; the panel reads the piece through `onPieceChange`). In both modes: Goal is a grid of
// cards, and each Angle card carries its own "Write with this angle" button — one click chooses
// the angle and the write starts at once (it replaces the AA-469 pick-then-confirm pair).
//
// Per ADR-2026-038 §0.2/§10.3 (tenant self-service — AA does not gate tenant content; the T8
// "gate" is the TENANT choosing, never AA): "Goal" is always the 8-value list (Bang 1), "Angle"
// is always the 3 LLM-generated options per request.
//
// Real back-navigation exists for exactly ONE step, because it's the only one the backend
// supports (AA-497's reopen_request(), approved -> reusable): from the Write card, "Change angle"
// reopens the SAME request and rewinds to the angle-choice card, no new LLM call. Channel has no
// dependency on which angle was picked (T9's write prompt applies channel style independently of
// the angle's own best_final_style) and is fixed at creation anyway (AA-522), so there's nothing
// to re-ask there.
//
// Full workflow:
//   1. Slate (SlateTab.tsx) picks a Subject -> creates the request (subject_id + channel already
//      set) -> either navigates to /portal/create/write?resume_request_id= (standalone) or, as
//      of AA-564 4.2, expands this wizard inline under the Subject row (embedded).
//   2. Tenant picks a Goal from the 8-value list.
//   3. Backend auto-applies fixed brand audience + formula, generates 3 angles, recommends one.
//   4. Tenant picks one of the 3 (recommended or not) — the real gate. status -> approved.
//      AA-668: one button per angle card ("Write with this angle") — no separate confirm.
//   5. AUTOMATICALLY: the write-step effect below fires T9's write the instant an angle is
//      approved. The server fills a NULL request CTA from the brand's default CTA (AA-771); only
//      when the brand has none does write() return 422 and the inline CTA field appear (AA-668).
//   6. ONE loading state while T9 writes + T10 checks (up to 2 attempts, inline) -> final result.
//
// API (via /api/tenant proxy -> Authorization: Bearer <cis_tenant_token>, tenant_id always
// resolved from the JWT):
//   GET  /api/tenant/v1/angle-gate/goals
//   GET  /api/tenant/v1/angle-gate/requests/{id}
//   POST /api/tenant/v1/angle-gate/requests/{id}/goal              {goal}
//   POST /api/tenant/v1/angle-gate/requests/{id}/choose            {idx}
//   POST /api/tenant/v1/angle-gate/requests/{id}/reopen             {}     — AA-497, "Change angle"
//   POST /api/tenant/v1/content-writing/requests/{id}/write         {cta?}  — AA-450/466, 202 +
//                                                                     'processing' placeholder,
//                                                                     poll GET .../pieces/{id}
//   GET  /api/tenant/v1/content-writing/pieces/{id}                 — AA-466 poll target
//   GET  /api/tenant/v1/content-writing/requests/{id}/latest-piece  — AA-522, resume support: the
//                                                                     latest piece for THIS
//                                                                     request's currently-chosen
//                                                                     angle, or {piece: null}.

import { useState, useEffect, useCallback, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button, EmptyState, Eyebrow, LinkButton, LoadingScreen, Modal, K, Section, Spinner, WriteOnly, mono, sans, serif, useLang, useT, Pressable } from "@/app/_kit";
import { StudioRoleGate } from "./StudioRoleGate";
import { ANGLE_MESSAGES } from "./writer.messages";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sparkles, CheckCircle2, ChevronRight, RotateCcw, AlertTriangle, ExternalLink, Compass } from "lucide-react";
import LiveWriter from "./LiveWriter";
import { CtaReviewNotice, ctaWarningFrom, useCtaReviewCheck, type CtaWarning } from "./CtaReviewNotice";
import { channelName, humanizeKey } from "./channelLabels";
import { atomReplacedNote, type AtomReplacement } from "@/lib/studio/myContent";
import { detailOf } from "./studioError";
import { STUDIO_CONFIRM_MESSAGES } from "./confirm.messages";
import { useConfirm } from "@/components/useConfirm";
import { WizardRefusal, refusalFromResponse, refusalOf, type Refusal } from "./wizardRefusal";

/** AA-668 — the goal's name from the 8-value list (`GET /v1/angle-gate/goals`), never its key:
 *  "introduction_awareness" → "Introduction / Awareness". Before the list loads, the key as words. */
export function goalLabel(goals: { key: string; name: string }[], key: string | null): string {
  if (!key) return "—";
  return goals.find(g => g.key === key)?.name ?? humanizeKey(key);
}

// AA-760 — the piece and angle polls are react-query `refetchInterval`s (one request in flight at a
// time, paused in a hidden tab) that stop on a terminal state. No hard ceiling any more: every
// tenant write is a job (`t9_write` / `t8_angles`) that always ends, and a job that ends without
// success marks the piece / request failed, so the poll always reaches a terminal state. After
// SLOW_AFTER_MS the poll slows down and the card says it is taking longer than usual.
const POLL_INTERVAL_MS = 3000;
const SLOW_POLL_INTERVAL_MS = 15_000;
const SLOW_AFTER_MS = 180_000;

interface Goal {
  key: string;
  name: string;
  description: string;
  logic: string;
  marketing_term: string;
}

interface AngleOption {
  idx: number;
  name: string;
  why_it_works: string;
  formula_fit: string;
  best_final_style: string;
  recommended: boolean;
  chosen: boolean;
  // AA-512 — measurable-ranking evidence (services/acp_angle_gate/ranking.py). Both null
  // together = never ranked (a pre-AA-512 legacy row) — the badge row is simply omitted then.
  answers: string[] | null;
  violations: string[] | null;
}

interface AngleGateRequest {
  request_id: string;
  atom_id: string;
  channel: string | null; // AA-522 — always set from creation now (fixed by the Subject); a
  // legacy pre-AA-522 row is the only way this is ever null.
  goal: string | null;
  cta: string | null; // AA-450 migration 114 — realistically NULL for every real request today.
  // AA-668: NULL is fine — the server falls back to the brand's default_cta (AA-771).
  // AA-497 — "reusable" is an approved request "Change angle" just reopened
  // (services/acp_angle_gate/service.py::reopen_request()): same "pick 1 of 3 already-generated
  // angles" UI as "pending_choice" below, choose() is unchanged either way.
  status: "pending_goal" | "pending_choice" | "approved" | "reusable";
  // AA-764 — angles are generated by a background job: `generating` while it runs (status stays
  // pending_goal), `generation_failed` when it ended without angles (choose a goal again).
  generating?: boolean;
  generation_failed?: boolean;
  angles: AngleOption[];
  // AA-512 — the real PAA pool this request's angles were ranked against (AA-501 migration 127,
  // snapshotted at set_goal_and_generate() time) — only used here for the badge's denominator
  // ("answers X/Y"), Y = people_also_ask.length.
  dfs_paa_snapshot: { people_also_ask: string[] } | null;
  // AA-512 — fixed header (Subject + Channel, "không sửa được ở đây"). subject_id null = a
  // legacy pre-AA-522 row (the removed atom-picker path).
  subject_id: string | null;
  subject_score: number | null;
  subject_place: string | null;
  subject_action: string | null;
  subject_hub_name: string | null;
  // AA-990 (CIS D2) — Adventure Asia rewrote the part of the tour this request was planned from (its atom is no
  // longer live): nothing more can be generated or written on it (T8/T9 answer 409 atom_replaced). The wizard shows
  // the state and turns every action off; the way out is a new post from Social Posts. atom_replacement = the unique
  // matching part of the rewritten tour, when CIS finds exactly one (a hint only).
  atom_replaced?: boolean;
  atom_replacement?: AtomReplacement | null;
}

// AA-990 — the replaced-request card: one clear state instead of a 409 after a click.
function AtomReplacedNotice({ req, onNewPost }: { req: AngleGateRequest; onNewPost: () => void }) {
  const t = useT(ANGLE_MESSAGES);
  const lang = useLang();
  return (
    <div role="status" data-testid="atom-replaced"
      style={{ padding: "12px 14px", background: K.accentTint, border: `1px solid ${K.accent}`, borderRadius: 8, fontFamily: sans }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: K.ink, marginBottom: 4 }}>
        <AlertTriangle size={13} color={K.accentDeep} aria-hidden /> {t("tourUpdated")}
      </div>
      <div style={{ fontSize: 12.5, color: K.body, lineHeight: 1.5, marginBottom: 10 }}>
        {atomReplacedNote(req.atom_replacement, lang)}
      </div>
      <Button variant="primary" size="sm" onClick={onNewPost}><Compass size={12} /> {t("goToSocial")}</Button>
    </div>
  );
}

// AA-450/AA-613/AA-614 — mirrors the tenant-safe piece shape every tenant-facing read now
// returns (services/acp_content_writing/service.py::_tenant_safe_piece / the 202 write placeholder
// / fetch_piece / fetch_latest_piece_for_request). The backend deliberately no longer exposes the
// raw `status` / `held_reason` / `gate_ledger` to the tenant — those are internal/admin-only. The
// FE only ever needs `ready_state`:
//   - "in_progress": T9 is still writing (the 202 placeholder, or a resumed in-flight piece).
//   - "ready": there's real content to use — approved OR held. A held piece is fully delivered
//     to the tenant here (My Content shows it exactly like approved, AA-613 #7); only its PUBLISH
//     is gated server-side (v1_publish 422, #8). The tenant never sees WHY it was held.
//   - "not_ready": a hard failure produced no content (retry).
export interface ContentPiece {
  piece_id: string;
  angle_gate_request_id: string;
  channel?: string | null;
  content_text: string | null;
  ready_state: "in_progress" | "ready" | "not_ready";
}

// AA-522 — 3 steps only now (Atom and Channel are gone with Luồng B).
type Step = 1 | 2 | 3;
const STEP_LABELS: [Step, "stepGoal" | "stepAngle" | "stepWrite"][] = [[1, "stepGoal"], [2, "stepAngle"], [3, "stepWrite"]];
const ANGLE_STEP: Step = 2;

function currentStep(req: AngleGateRequest | null): Step {
  if (!req) return 1;
  if (req.status === "pending_goal") return 1;
  if (req.status === "pending_choice" || req.status === "reusable") return 2;
  return 3; // approved
}

// AA-512 — fixed, non-editable header shown above the Stepper (Linear: "Header cố định hiện
// Subject + Channel đã chọn, không sửa được ở đây"). Renders nothing for a legacy pre-AA-522 row
// with no subject_id.
function SubjectHeader({ req }: { req: AngleGateRequest }) {
  const t = useT(ANGLE_MESSAGES);
  const lang = useLang();
  const place = req.subject_place ?? req.subject_hub_name;
  const detail = req.subject_place && req.subject_action ? `${req.subject_place} — ${req.subject_action}` : place;
  return (
    <div style={{ padding: "10px 14px", background: K.bg, border: `1px solid ${K.line2}`, borderRadius: 8, fontFamily: sans }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: K.ink }}>
          {t("writingFor", req.channel ? channelName(req.channel, lang) : "—")}
        </span>
        {/* AA-1220: no subject score here; agencies see content, never an internal score */}
      </div>
      {detail && <div style={{ fontSize: 12, color: K.muted, marginTop: 4 }}>{detail}</div>}
    </div>
  );
}

// AA-512 — the 2 measurable badges on an angle card. Omitted entirely when this angle was never
// ranked (answers/violations both null — a pre-AA-512 legacy row).
function AngleRankingBadges({ angle, paaTotal }: { angle: AngleOption; paaTotal: number }) {
  const t = useT(ANGLE_MESSAGES);
  if (angle.answers === null || angle.violations === null) return null;
  const n = angle.violations.length;
  return (
    <div style={{ display: "flex", gap: 8, marginTop: 8, paddingTop: 8, borderTop: `1px solid ${K.line2}` }}>
      <span
        title={angle.answers.length ? angle.answers.join("; ") : t("noPaa")}
        style={{ fontSize: 11.5, color: K.muted, fontFamily: sans }}
      >
        {paaTotal > 0 ? t("answersPaa", angle.answers.length, paaTotal) : t("noPaaShort")}
      </span>
      <span
        title={angle.violations.join("; ") || t("noAvoid")}
        style={{ fontSize: 11.5, fontFamily: sans, color: n > 0 ? K.accentDeep : K.muted }}
      >
        {n > 0 ? t("avoidHits", n) : t("zeroAvoid")}
      </span>
    </div>
  );
}

// Mirrors SlotPickerPanel.tsx's Breadcrumb — same visual language (chevron-separated, active
// crumb bold, past crumbs dim + checked), but only the "2 Angle" crumb is ever clickable, and
// only from step 3, because reopen_request() is the only backend endpoint that actually supports
// jumping back a step.
function Stepper({ step, canChangeAngle, onChangeAngle }: {
  step: Step; canChangeAngle: boolean; onChangeAngle: () => void;
}) {
  const t = useT(ANGLE_MESSAGES);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", padding: "8px 0" }}>
      {STEP_LABELS.map(([n, label], i) => {
        const done = n < step;
        const active = n === step;
        const clickable = n === ANGLE_STEP && step > ANGLE_STEP && canChangeAngle;
        const crumbStyle: React.CSSProperties = {
          display: "inline-flex", alignItems: "center", gap: 4, fontFamily: sans, fontSize: 12.5,
          fontWeight: active ? 700 : 500, color: active ? K.ink : done ? K.muted : K.muted2,
          background: "none", border: "none", padding: 0, cursor: clickable ? "pointer" : "default",
        };
        const content = <>{done && <CheckCircle2 size={12} color={K.success} />} {n} · {t(label)}</>;
        return (
          <span key={n} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {i > 0 && <ChevronRight size={13} color={K.muted2} />}
            {clickable
              ? <LinkButton tone="inherit" size="inherit" onClick={onChangeAngle} style={crumbStyle} title={t("changeAngleTitle")}>{content}</LinkButton>
              : <span style={crumbStyle}>{content}</span>}
          </span>
        );
      })}
    </div>
  );
}

// AA-569 — replaces the old inline result card (which showed full content_text +
// attempt_number + raw held_reason, right here in the wizard). This popup confirms the write
// finished and links to My Content (ReviewList.tsx) — deliberately no content preview, no
// status-specific gate/technical wording, same regardless of approved/held, per Nghiệp's
// explicit build decision (AA-569).
function WriteDonePopup({ onClose, onOpenInMyContent }: {
  onClose: () => void; onOpenInMyContent: () => void;
}) {
  const t = useT(ANGLE_MESSAGES);
  // AA-760 audit — on the kit Modal (was a hand-rolled overlay: no Escape, no aria-modal).
  return (
    <Modal open onClose={onClose} width={360}>
      <div style={{ textAlign: "center", fontFamily: sans, padding: "10px 6px 4px" }}>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 12 }}>
          <CheckCircle2 size={36} color={K.success} aria-hidden />
        </div>
        <div style={{ fontFamily: serif, fontSize: 17, fontWeight: 600, color: K.ink, marginBottom: 6 }}>
          {t("contentReady")}
        </div>
        <p style={{ fontSize: 12.5, color: K.muted, lineHeight: 1.5, margin: "0 0 20px" }}>
          {t("contentReadySub")}
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <Button variant="primary" onClick={onOpenInMyContent}><ExternalLink size={13} /> {t("openInMyContent")}</Button>
          <Button variant="ghost" onClick={onClose}>{t("stayHere")}</Button>
        </div>
      </div>
    </Modal>
  );
}

export default function AngleGateWizard({ requestId, embedded = false, onPieceChange, onDetachedPiece }: {
  requestId: string | null;
  embedded?: boolean;
  // AA-668 — the Writer panel's view of the current piece (null = none yet / cleared). The panel
  // renders the finished piece + its actions, and keeps watching an in-progress piece after the
  // tenant closes it. Must be a stable callback (a useState setter or useCallback).
  onPieceChange?: (piece: ContentPiece | null) => void;
  // AA-668 — a write the tenant started (angle clicked) whose 202 placeholder (or in-progress
  // latest piece) arrives AFTER this wizard unmounted, i.e. the Writer panel was closed in the
  // ~1-2 s between the click and the write call answering. The job runs either way; this hands
  // the piece to the Slate's background watcher so the "is ready" toast still fires.
  onDetachedPiece?: (piece: ContentPiece) => void;
}) {
  const router = useRouter();
  const t = useT(ANGLE_MESSAGES);
  const c = useT(STUDIO_CONFIRM_MESSAGES);
  const lang = useLang();
  const { confirm, dialog } = useConfirm();

  const [goals, setGoals] = useState<Goal[]>([]);
  // AA-522 — only gates the initial paint while a requestId is actually being resolved; with
  // none given there's nothing to wait for, the empty state below renders immediately.
  const [initialLoading, setInitialLoading] = useState(!!requestId);

  const [selectedGoal, setSelectedGoal] = useState("");

  const [req, setReq] = useState<AngleGateRequest | null>(null);
  const [generating, setGenerating] = useState(false);
  const [choosing, setChoosing] = useState<number | null>(null);
  const [error, setError] = useState<Refusal>(null);

  // AA-497 — "Change angle" (step 3 -> back to step 2), see changeAngle() below.
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);

  // AA-450 — write + inline T10 check. AA-466: `writing` spans the whole 202+poll cycle.
  const [piece, setPiece] = useState<ContentPiece | null>(null);
  const [writing, setWriting] = useState(false);
  const [writeError, setWriteError] = useState<Refusal>(null);
  const [needsCtaInput, setNeedsCtaInput] = useState(false);
  const [ctaInput, setCtaInput] = useState("");
  // AA-819 follow-up — a typed CTA that mentions reviews or ratings is still written, with a
  // warning: live while typing, then from the write response.
  const liveCtaWarning = useCtaReviewCheck(needsCtaInput ? ctaInput : "");
  const [writeCtaWarning, setWriteCtaWarning] = useState<CtaWarning>(null);
  // AA-760 — the piece being polled (null = no poll) and when that poll started (for the slow note).
  const [pollPieceId, setPollPieceId] = useState<string | null>(null);
  const [pollStartedAt, setPollStartedAt] = useState(0);

  // AA-668 — false once this wizard unmounted (Writer panel closed). A fetch still in flight at
  // that moment must not start a poll interval nobody will ever clear (the unmount cleanup has
  // already run); a just-started write goes to onDetachedPiece instead.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // AA-569 — only true right after a write this session just finished (set inside pollPiece's
  // success branch below), never when resuming an already-finished piece via the latest-piece
  // effect further down — a tenant revisiting a done request shouldn't get a popup for nothing
  // that just happened.
  const [showDonePopup, setShowDonePopup] = useState(false);

  // AA-522 — tracks which request_id the write-step effect below has already resolved (fetched
  // latest-piece for, and either restored it or decided to auto-write/ask-for-CTA), so it runs
  // exactly once per real "arrival at the write step" rather than re-firing on every setReq() no-
  // op. Reset in changeAngle()'s success handler so a reopen+re-choose cycle gets a fresh check.
  const resolvedWriteStepFor = useRef<string | null>(null);

  useEffect(() => {
    fetch("/api/tenant/v1/angle-gate/goals")
      .then(r => (r.ok ? r.json() : { goals: [] }))
      .then(d => setGoals(d.goals ?? []))
      .catch(() => {});
  }, []);

  // AA-764 — POST .../goal returns 202 while a t8_angles job generates the angles; poll the
  // request until it leaves `generating`. AA-760: a react-query poll (was setInterval + an async
  // callback, which could overlap requests and gave up after 180 s).
  const [pollAnglesId, setPollAnglesId] = useState<string | null>(null);
  const [anglesStartedAt, setAnglesStartedAt] = useState(0);
  const settleAngles = useCallback((d: AngleGateRequest) => {
    setReq(d);
    if (d.generating) return false;
    setGenerating(false);
    if (d.generation_failed) setError(t("anglesFailed"));
    return true;
  }, [t]);
  const pollAngles = useCallback((requestId: string) => {
    if (!aliveRef.current) return; // unmounted — the t8_angles job finishes server-side anyway
    setGenerating(true);
    setAnglesStartedAt(Date.now());
    setPollAnglesId(requestId);
  }, []);
  useQuery({
    queryKey: ["angle-gate-request-poll", pollAnglesId],
    enabled: !!pollAnglesId,
    gcTime: 0,
    staleTime: 0,
    queryFn: async () => {
      const r = await fetch(`/api/tenant/v1/angle-gate/requests/${pollAnglesId}`);
      if (!r.ok) throw new Error(`angle request ${r.status}`); // transient — the next tick retries
      const d: AngleGateRequest = await r.json();
      // The poll tick settles the wizard (an async callback, not an effect); a settled request
      // ends the poll.
      if (aliveRef.current && settleAngles(d)) setPollAnglesId(null);
      return d;
    },
    refetchInterval: (q) => (q.state.data && !q.state.data.generating ? false
      : Date.now() - anglesStartedAt > SLOW_AFTER_MS ? SLOW_POLL_INTERVAL_MS : POLL_INTERVAL_MS),
    retry: false,
  });

  // AA-497/AA-522 — load the resumed request. Loads straight into whatever card its real status
  // calls for (goal / angle-choice / write) — no separate "resume" branch needed, the per-status
  // cards below already cover every value the API can return.
  useEffect(() => {
    if (!requestId) return;
    fetch(`/api/tenant/v1/angle-gate/requests/${requestId}`)
      .then(async r => (r.ok ? r.json() : Promise.reject(await r.json().catch(() => ({})))))
      .then((d: AngleGateRequest) => {
        setReq(d);
        // AA-764 — resumed while the angle job is still running: keep showing progress.
        if (d.generating) { if (d.goal) setSelectedGoal(d.goal); pollAngles(d.request_id); }
      })
      .catch(e => setError(detailOf(e) || t("loadFailed")))
      .finally(() => setInitialLoading(false));
  }, [requestId, pollAngles, t]);

  const submitGoal = useCallback(() => {
    if (!req || !selectedGoal) return;
    setGenerating(true); setError(null);
    fetch(`/api/tenant/v1/angle-gate/requests/${req.request_id}/goal`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ goal: selectedGoal }),
    })
      .then(async r => (r.ok ? r.json() : Promise.reject(await refusalFromResponse(r))))
      .then((d: AngleGateRequest) => { if (!settleAngles(d)) pollAngles(d.request_id); })
      .catch(e => { setGenerating(false); setError(refusalOf(e, t("anglesRetry"), lang)); }); // AA-1126 L1: 402 = banner
  }, [req, selectedGoal, settleAngles, pollAngles, t, lang]);

  const stopPolling = useCallback(() => setPollPieceId(null), []);

  // AA-466 — single-piece poll for the 202 placeholder. AA-760: a react-query poll that stops on a
  // terminal ready_state (was setInterval with a 180 s ceiling that showed "still working").
  const pollPiece = useCallback((pieceId: string) => {
    if (!aliveRef.current) return; // unmounted — see aliveRef; the t9_write job keeps running
    setPollStartedAt(Date.now());
    setPollPieceId(pieceId);
  }, []);
  const pieceQuery = useQuery({
    queryKey: ["angle-gate-piece-poll", pollPieceId],
    enabled: !!pollPieceId,
    gcTime: 0,
    staleTime: 0,
    queryFn: async () => {
      const r = await fetch(`/api/tenant/v1/content-writing/pieces/${pollPieceId}`);
      if (!r.ok) throw new Error(`piece ${r.status}`); // transient — the backend keeps working
      const fresh: ContentPiece = await r.json();
      if (fresh.ready_state !== "in_progress" && aliveRef.current) {
        setPollPieceId(null);
        setPiece(fresh);
        setWriting(false);
        // AA-569/AA-614 — the ONLY place this fires: a write that started THIS session just
        // reached a terminal outcome. "ready" (approved OR held — both have real content to
        // review) shows the done popup; "not_ready" (a hard failure) keeps its own inline retry
        // state below instead — nothing to "review in My Content" for that case.
        if (fresh.ready_state === "ready" && !embedded) setShowDonePopup(true);
      }
      return fresh;
    },
    refetchInterval: (q) => (q.state.data && q.state.data.ready_state !== "in_progress" ? false
      : Date.now() - pollStartedAt > SLOW_AFTER_MS ? SLOW_POLL_INTERVAL_MS : POLL_INTERVAL_MS),
    retry: false,
  });
  // Taking longer than usual (still polling, slower): a note, never a failure.
  const writingSlow = writing && !!pollPieceId && pieceQuery.dataUpdatedAt - pollStartedAt > SLOW_AFTER_MS;

  // AA-668 — keep the Writer panel's copy of the piece in step (finished view, background watch).
  useEffect(() => { onPieceChange?.(piece); }, [piece, onPieceChange]);

  // AA-450 — `cta` only ever overrides a NULL angle_gate_request.cta. AA-466: POST returns 202 +
  // a 'processing' placeholder immediately — the real result comes from polling.
  const writeContent = useCallback((requestId: string, cta?: string) => {
    setWriting(true); setWriteError(null); setNeedsCtaInput(false);
    setWriteCtaWarning(null);
    fetch(`/api/tenant/v1/content-writing/requests/${requestId}/write`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cta ? { cta } : {}),
    })
      .then(async r => {
        if (r.status === 422) {
          // MissingCTAError — the request has no CTA AND the brand has no default CTA (the
          // server tries both first, AA-771). AA-668: this is now the ONLY path that asks the
          // tenant for a CTA — "ask, don't fabricate", inline, not a separate step.
          setWriting(false);
          setNeedsCtaInput(true);
          return null;
        }
        if (!r.ok) throw await refusalFromResponse(r); // AA-1126 L1: 402 = the allowance banner
        return r.json();
      })
      .then((placeholder: ContentPiece | null) => {
        if (!placeholder) return; // 422 branch above already handled its own state
        setWriteCtaWarning(ctaWarningFrom(placeholder));
        if (!aliveRef.current) { onDetachedPiece?.(placeholder); return; }
        setPiece(placeholder);
        pollPiece(placeholder.piece_id);
      })
      .catch(e => {
        setWriting(false);
        setWriteError(refusalOf(e, t("writeFailed"), lang));
      });
  }, [pollPiece, onDetachedPiece, t, lang]);

  // AA-522 — the ONE place that decides what the write step should show, whether arrived at via
  // a fresh choose(), a reload/resume, or a "Change angle" re-choice: ask the server for the
  // latest content_piece under the currently-chosen angle (GET .../latest-piece). This is the
  // actual fix for this issue's bug — the old code trusted local React state (`needsCtaInput`)
  // that a reload silently wiped, leaving the tenant stuck on an empty Write card with no CTA
  // form and no button. Runs once per request_id (resolvedWriteStepFor ref guard); changeAngle()
  // resets that ref so a re-choice gets a fresh check instead of showing the PREVIOUS angle's
  // stale piece (the backend query is itself also scoped to the current chosen option, as a
  // second layer of protection against that).
  useEffect(() => {
    if (!req || req.status !== "approved") return;
    if (resolvedWriteStepFor.current === req.request_id) return;
    resolvedWriteStepFor.current = req.request_id;

    fetch(`/api/tenant/v1/content-writing/requests/${req.request_id}/latest-piece`)
      .then(r => (r.ok ? r.json() : { piece: null }))
      .then(({ piece: latest }: { piece: ContentPiece | null }) => {
        if (latest) {
          if (!aliveRef.current) {
            if (latest.ready_state === "in_progress") onDetachedPiece?.(latest);
            return;
          }
          setPiece(latest);
          if (latest.ready_state === "in_progress") { setWriting(true); pollPiece(latest.piece_id); }
          return;
        }
        // AA-990 — a replaced request cannot be written (409 atom_replaced): the notice says so instead.
        if (req.atom_replaced) return;
        // No piece written yet under this angle: write immediately. AA-668 — this used to ask
        // for a CTA up front whenever req.cta was NULL (every real request), even though the
        // server fills it from the brand's default CTA (AA-771). writeContent() handles the one
        // real gap — a brand with no default CTA — through the server's 422.
        writeContent(req.request_id);
      })
      .catch(() => {
        // Best-effort — worst case the tenant sees a blank Write card and can press "Retry"/
        // re-enter a CTA manually; not worth surfacing as a hard error for a resume-convenience
        // lookup.
      });
  }, [req, writeContent, pollPiece, onDetachedPiece]);

  const choose = useCallback((idx: number) => {
    if (!req) return;
    setChoosing(idx); setError(null);
    fetch(`/api/tenant/v1/angle-gate/requests/${req.request_id}/choose`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idx }),
    })
      .then(async r => (r.ok ? r.json() : Promise.reject(await r.json().catch(() => ({})))))
      .then(d => setReq(d)) // AA-522 — the write-step effect above now owns firing the write call
      .catch(e => setError(detailOf(e) || t("chooseFailed")))
      .finally(() => setChoosing(null));
  }, [req, t]);

  // AA-497 — "Change angle" (available from step 3, status 'approved'): reopens THIS SAME
  // request (approved -> reusable, no new LLM call) and rewinds the UI to the angle-choice card.
  const changeAngle = useCallback(() => {
    if (!req) return;
    setReopening(true); setReopenError(null);
    fetch(`/api/tenant/v1/angle-gate/requests/${req.request_id}/reopen`, { method: "POST" })
      .then(async r => (r.ok ? r.json() : Promise.reject(await r.json().catch(() => ({})))))
      .then(d => {
        setReq(d);
        stopPolling();
        setPiece(null); setWriteError(null); setNeedsCtaInput(false);
        setShowDonePopup(false); setWriteCtaWarning(null);
        resolvedWriteStepFor.current = null; // AA-522 — force a fresh latest-piece check on re-choice
      })
      .catch(e => setReopenError(detailOf(e) || t("reopenFailed")))
      .finally(() => setReopening(false));
  }, [req, stopPolling, t]);

  // "Start over" (standalone page only) — returns to the empty state (the tenant picks a new
  // Subject from the Slate to start again). The Writer panel (embedded, AA-668) has no such
  // button: closing the panel is the way out. Confirms before wiping real progress (a goal
  // already submitted means at least one real LLM call happened).
  // AA-1218: the kit confirm instead of the browser's window.confirm.
  const reset = useCallback(async () => {
    const ask = { title: c("startOverTitle"), body: t("startOverConfirm"), confirmLabel: c("startOverAction"), destructive: true, testId: "start-over-confirm" };
    if (req && (await confirm(ask)) === null) return;
    stopPolling();
    setReq(null); setSelectedGoal(""); setError(null);
    setPiece(null); setWriteError(null); setNeedsCtaInput(false); setCtaInput("");
    setReopenError(null); setShowDonePopup(false); setWriteCtaWarning(null);
    resolvedWriteStepFor.current = null;
    router.push("/portal/create/write");
  }, [req, stopPolling, router, t, c, confirm]);

  if (initialLoading) return <LoadingScreen message={t("loading")} />;

  const step = currentStep(req);
  const replaced = !!req?.atom_replaced; // AA-990: every generate / choose / write action is off
  const chosenAngle = req?.angles.find(a => a.chosen) ?? null;
  // AA-668 — inside the Writer panel the drawer is the frame, so the step cards drop their own
  // border/padding instead of nesting a card in a card.
  // Embedded in the writer panel: no card frame of its own (the panel is the frame).
  const cardStyle: React.CSSProperties | undefined = embedded ? { border: "none", background: "transparent" } : undefined;
  const cardBody: React.CSSProperties = embedded ? { padding: 0 } : { padding: "22px 22px 20px" };

  return (
    // AA-524 — was maxWidth:720, a real outlier vs t7/t10's full-width convention (measured live:
    // 720 of ~1148px available on the standalone page, ~63% used). Bumped to 880, not removed
    // entirely — Goal/Angle cards here are prose (why_it_works/formula_fit/best_final_style), a
    // single-column reading layout, not a grid; going edge-to-edge would stretch those lines
    // well past a comfortable reading width. 880 meaningfully closes the gap (~77% used) while
    // keeping line length reasonable.
    <StudioRoleGate fields="disabled" testId="writer-gate">
    <div style={{ display: "flex", flexDirection: "column", gap: embedded ? 16 : 20, maxWidth: embedded ? undefined : 880 }}>
      <p style={{ fontSize: 12, color: K.muted, margin: 0, lineHeight: 1.5 }}>
        {t("intro")}
      </p>

      {/* AA-668 — the Writer panel's own header already names the Subject and Channel. */}
      {req?.subject_id && !embedded && <SubjectHeader req={req} />}

      {req && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", borderBottom: `1px solid ${K.line2}` }}>
          <Stepper step={step} canChangeAngle={req.status === "approved" && !replaced} onChangeAngle={changeAngle} />
          {!embedded && <WriteOnly><Button variant="ghost" size="sm" onClick={() => void reset()}><RotateCcw size={12} /> {t("startOver")}</Button></WriteOnly>}
        </div>
      )}

      {req && replaced && (
        <AtomReplacedNotice req={req} onNewPost={() => router.push("/portal/create/social")} />
      )}

      <WizardRefusal refusal={error} />

      {/* AA-522 — no more raw atom picker: every request now starts from the Slate. */}
      {!req && (
        <Section bodyStyle={cardBody}>
          <Eyebrow as="h3" style={{ marginBottom: 16 }}>{t("pickSubject")}</Eyebrow>
          {/* AA-576: every piece starts from a topic picked in Social Posts or Articles. */}
          <EmptyState icon={<Compass size={32} strokeWidth={1.5} color={K.accent} />} title={t("nothingToWrite")}
            description={t("nothingToWriteSub")}
            action={<Button variant="primary" onClick={() => router.push("/portal/create/social")}>{t("goToSocial")}</Button>} />
        </Section>
      )}

      {req && req.status === "pending_goal" && (
        <Section style={cardStyle} bodyStyle={cardBody}>
          <Eyebrow as="h3" style={{ marginBottom: 16 }}>{t("chooseGoal")}</Eyebrow>
          {/* AA-668 — goal cards in a grid (2 columns in the panel / on desktop, 1 on a phone) so
              all 8 fit without scrolling. Picking a goal only selects it; angles cost an LLM call,
              so they start from the button below. */}
          <div role="radiogroup" aria-label={t("contentGoal")} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 230px), 1fr))", gap: 8 }}>
            {goals.map(g => {
              const on = selectedGoal === g.key;
              return (
                // A choice card of the goal radio group: the kit Pressable (no look of its own) with the card style.
                <Pressable key={g.key} role="radio" aria-checked={on} disabled={generating || replaced}
                  testId={`goal-${g.key}`}
                  onClick={() => setSelectedGoal(g.key)} style={{
                    textAlign: "left", padding: "10px 14px", borderRadius: 8,
                    cursor: generating ? "default" : "pointer", minWidth: 0,
                    border: `1px solid ${on ? K.accent : K.line}`, borderWidth: on ? 2 : 1,
                    background: on ? K.accentTint : K.card, fontFamily: sans,
                  }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: K.ink }}>{g.name}</div>
                  <div style={{ fontSize: 11.5, color: K.muted, marginTop: 2, lineHeight: 1.45 }}>{g.description}</div>
                </Pressable>
              );
            })}
          </div>
          <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <WriteOnly>
              <Button variant="primary" disabled={!selectedGoal || generating || replaced} onClick={submitGoal}>
                {generating ? <>{t("generating")}</> : <><Sparkles size={13} /> {t("generate")}</>}
              </Button>
            </WriteOnly>
            {generating && (
              <span role="status" style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, color: K.muted }}>
                <Spinner size={14} /> {embedded ? t("underMinutePanel") : t("underMinute")}
              </span>
            )}
          </div>
        </Section>
      )}

      {req && (req.status === "pending_choice" || req.status === "reusable") && (
        // This card ONLY shows while actively choosing (not once approved — see the Write card's
        // meta row below for the post-choice summary). AA-668: each card has its own "Write with
        // this angle" button — one click chooses it and the write starts (no confirm step).
        <Section style={cardStyle} bodyStyle={cardBody}>
          <Eyebrow as="h3" style={{ marginBottom: 16 }}>{req.status === "reusable" ? t("chooseDifferent") : t("chooseAngle")}</Eyebrow>
          <p style={{ fontSize: 12.5, color: K.muted, margin: "0 0 14px", lineHeight: 1.5 }}>
            {req.status === "reusable"
              ? t("pickDifferent")
              : t("pickOne")}
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {req.angles.map(a => {
              const busy = choosing === a.idx;
              return (
                <div key={a.idx} data-testid={`angle-${a.idx}`}
                  style={{
                    textAlign: "left", width: "100%", boxSizing: "border-box",
                    padding: "14px 16px", borderRadius: 10, position: "relative", fontFamily: sans,
                    border: `1px solid ${a.chosen ? K.success : a.recommended ? K.accentSoft : K.line}`,
                    background: a.chosen ? K.successSoft : a.recommended ? K.accentTint : K.card,
                  }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
                    <span style={{ fontFamily: serif, fontSize: 15, fontWeight: 600, color: K.ink }}>{a.name}</span>
                    {a.recommended && <Badge>{t("recommended")}</Badge>}
                    {a.chosen && <Badge>{t("currentlyChosen")}</Badge>}
                  </div>
                  <div style={{ fontSize: 12.5, color: K.body, marginBottom: 4 }}>
                    <strong>{t("whyItWorks")}</strong> {a.why_it_works}
                  </div>
                  <div style={{ fontSize: 12.5, color: K.body, marginBottom: 4 }}>
                    <strong>{t("formulaFit")}</strong> <span style={{ fontFamily: mono }}>{a.formula_fit}</span>
                  </div>
                  <div style={{ fontSize: 12.5, color: K.body }}>
                    <strong>{t("bestStyle")}</strong> {a.best_final_style}
                  </div>
                  <AngleRankingBadges angle={a} paaTotal={req.dfs_paa_snapshot?.people_also_ask.length ?? 0} />
                  {!a.chosen && (
                    <WriteOnly>
                    <div style={{ marginTop: 10 }}>
                      <Button variant={a.recommended ? "primary" : "secondary"} size="sm"
                        disabled={choosing !== null || replaced} onClick={() => choose(a.idx)}>
                        {busy ? t("starting") : <><Sparkles size={12} /> {t("writeWithAngle")}</>}
                      </Button>
                    </div>
                    </WriteOnly>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {req && req.status === "approved" && (
        <Section style={cardStyle} bodyStyle={cardBody}>
          <Eyebrow as="h3" style={{ marginBottom: 16 }}>{t("write")}</Eyebrow>

          {chosenAngle && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", marginBottom: 14, padding: "10px 12px", background: K.bg, border: `1px solid ${K.line2}`, borderRadius: 8 }}>
              <div style={{ fontSize: 12.5, color: K.body }}>
                <strong>{t("angleLabel")}</strong> {chosenAngle.name}
                <span style={{ color: K.muted2 }}> · </span>
                <strong>{t("goalLabel")}</strong> {goalLabel(goals, req.goal)}
                <span style={{ color: K.muted2 }}> · </span>
                <strong>{t("channelLabel")}</strong> {req.channel ? channelName(req.channel, lang) : "—"}
              </div>
              {!writing && !replaced && (
                <WriteOnly>
                  <Button size="sm" variant="secondary" disabled={reopening} onClick={changeAngle}>
                    {reopening ? t("reopening") : t("changeAngle")}
                  </Button>
                </WriteOnly>
              )}
            </div>
          )}

          {!needsCtaInput && <CtaReviewNotice warning={writeCtaWarning} style={{ marginBottom: 10 }} />}

          {reopenError && (
            <div style={{ padding: "9px 12px", background: K.dangerSoft, border: `1px solid ${K.dangerBorder}`, borderRadius: 8, fontSize: 12, color: K.danger, marginBottom: 10 }}>
              {reopenError}
            </div>
          )}

          {/* AA-637 — live steps + text while T9 writes; falls back to the spinner line until the
              placeholder piece id is known. */}
          {writing && (piece?.piece_id ? (
            <div style={{ marginBottom: 12 }}>
              <LiveWriter kind="piece" jobId={piece.piece_id} title={t("writingYourPost")} compact={embedded} />
            </div>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 4px", color: K.muted, fontSize: 13 }}>
              <Spinner size={16} /> {t("writingChecking")}
            </div>
          ))}

          {writingSlow && (
            <div role="status" style={{ padding: "9px 12px", background: K.accentTint, border: `1px solid ${K.accent}`, borderRadius: 8, marginBottom: 10, fontSize: 12.5, color: K.body, lineHeight: 1.5 }}>
              {embedded ? t("slowPanel") : t("slow")}
            </div>
          )}

          {needsCtaInput && !writing && !replaced && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 12.5, color: K.body, lineHeight: 1.5 }}>
                {t("needsCta")}{" "}
                <Link href="/portal/brand" style={{ color: K.accentDeep, fontWeight: 600 }}>
                  {t("setDefaultCta")}
                </Link>{" "}
                {t("notAskedAgain")}
              </div>
              <input value={ctaInput} onChange={e => setCtaInput(e.target.value)}
                placeholder={t("ctaPlaceholder")}
                style={{ padding: "9px 12px", background: K.card, border: `1px solid ${K.line}`, borderRadius: 8, color: K.body, fontSize: 13, fontFamily: sans }} />
              <CtaReviewNotice warning={liveCtaWarning} />
              <div>
                <WriteOnly>
                  <Button variant="primary" disabled={!ctaInput.trim()}
                    onClick={() => writeContent(req.request_id, ctaInput.trim())}>
                    <Sparkles size={13} /> {t("writeContent")}
                  </Button>
                </WriteOnly>
              </div>
            </div>
          )}

          <WizardRefusal refusal={writeError} hidden={writing} gap={10} />

          {piece && !writing && piece.ready_state === "not_ready" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, color: K.danger }}>
                <AlertTriangle size={13} /> {t("wentWrong")}
              </div>
              <div>
                <WriteOnly>
                  <Button size="sm" variant="primary" disabled={replaced} onClick={() => writeContent(req.request_id)}>
                    <Sparkles size={13} /> {t("retry")}
                  </Button>
                </WriteOnly>
              </div>
            </div>
          )}

          {/* AA-569 — no more inline result card here (used to show full content_text +
              attempt_number + raw held_reason). Just a minimal, non-technical confirmation +
              link — same wording regardless of approved/held, real content lives in My Content
              now. WriteDonePopup (rendered at the bottom of this component) covers the "just
              finished this session" moment; this line stays visible afterward (popup dismissed,
              or a resumed already-finished request) so the card never looks empty/broken. */}
          {/* AA-668 — the Writer panel shows the finished piece and its actions itself. */}
          {piece && !writing && piece.ready_state === "ready" && !embedded && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 12px", background: K.successSoft, border: `1px solid ${K.success}`, borderRadius: 8, fontSize: 12.5, color: K.body }}>
              <CheckCircle2 size={14} color={K.success} />
              {t("ready")}{" "}
              <a
                onClick={() => router.push(`/portal/content?piece=${piece.piece_id}`)}
                style={{ color: K.accentDeep, fontWeight: 600, cursor: "pointer", textDecoration: "underline" }}
              >
                {t("viewInMyContent")}
              </a>
            </div>
          )}
        </Section>
      )}

      {showDonePopup && piece && (
        <WriteDonePopup
          onClose={() => setShowDonePopup(false)}
          onOpenInMyContent={() => router.push(`/portal/content?piece=${piece.piece_id}`)}
        />
      )}
      {dialog}
    </div>
    </StudioRoleGate>
  );
}
