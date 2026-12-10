"use client";
// web/app/(studio)/portal/_components/SiteState.tsx
// AA-1372 — My Tours: the site-state badge of a version (live / waiting for my approval / not on my site) and the
// drawer's "My TripPlanner site" panel with "Show on my site" and "Reject" (lib/studio/siteState.ts holds the rules;
// CIS computes the state). Kit parts only (StatusBadge, Button, tokens): light and dark follow the kit theme.
// AA-1240: a viewer sees the kit lock note (StudioLockNote, the studio's one "only … can" style) instead of a line of its
// own; the buttons are kit WriteOnly controls too, so a read-only gate above hides them whatever the role answer.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { Button, K, StatusBadge, WriteOnly, useT, type UiLang } from "@/app/_kit";
import { StudioLockNote } from "./StudioRoleGate";
import type { ConfirmRequest } from "@/components/useConfirm";
import {
  SITE_BADGE, canDecide, siteActions, siteExplainKey, siteStateOf, type SiteDecision, type SiteFields, type SiteState,
} from "@/lib/studio/siteState";
import { SITE_STATE_MESSAGES } from "./siteState.messages";
import { ERROR_MESSAGES } from "./errors.messages";
import { decideVersion, type Version } from "./catalogApi";
import { plainError } from "./studioError";
import { WorkStatusBadge, tourWorkStatus } from "./workStatus";

const STATE_LABEL = {
  live: "stateLive",
  waiting_approval: "stateWaiting",
  not_shown: "stateNotShown",
} as const satisfies Record<SiteState, keyof typeof SITE_STATE_MESSAGES.en>;

/** The badge of a version's site state; nothing when CIS sent no state (the caller shows the work status then). */
export function SiteStateBadge({ version }: { version: SiteFields }) {
  const t = useT(SITE_STATE_MESSAGES);
  const state = siteStateOf(version);
  if (!state) return null;
  return <StatusBadge status={SITE_BADGE[state]} label={t(STATE_LABEL[state])} />;
}

export type SitePanelProps = {
  version: SiteFields;
  role: string | null;
  /** Unsaved edits in the drawer: approving shows the SAVED text, so "Show on my site" waits for a save. */
  dirty: boolean;
  /** The decision being saved, or null. */
  deciding: SiteDecision | null;
  onDecide: (action: SiteDecision) => void;
};

/** The drawer's "My TripPlanner site" panel. Hidden when CIS sent no state (before the CIS change is deployed). */
export function SitePanel({ version, role, dirty, deciding, onDecide }: SitePanelProps) {
  const t = useT(SITE_STATE_MESSAGES);
  const explain = siteExplainKey(version);
  if (!siteStateOf(version) || !explain) return null;
  const actions = siteActions(version, role);
  return (
    <section aria-labelledby="site-panel-heading" data-testid="site-panel"
      style={{ marginBottom: 14, padding: "10px 12px", border: `1px solid ${K.line}`, borderRadius: 8, background: K.bg }}>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <h3 id="site-panel-heading" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: K.ink }}>{t("heading")}</h3>
          <SiteStateBadge version={version} />
        </div>
        <SiteButtons actions={actions} dirty={dirty} deciding={deciding} onDecide={onDecide} />
      </div>
      <p style={{ margin: "6px 0 0", fontSize: 11.5, color: K.body, lineHeight: 1.5 }}>{t(explain)}</p>
      {actions.show && dirty && <p style={{ margin: "4px 0 0", fontSize: 11.5, color: K.muted }}>{t("saveFirst")}</p>}
      {!canDecide(role) && role !== null && siteStateOf(version) === "waiting_approval" && (
        <div style={{ marginTop: 6 }}><StudioLockNote testId="site-viewer-note" /></div>
      )}
    </section>
  );
}

function SiteButtons({ actions, dirty, deciding, onDecide }: {
  actions: { show: boolean; reject: boolean }; dirty: boolean; deciding: SiteDecision | null;
  onDecide: (action: SiteDecision) => void;
}) {
  const t = useT(SITE_STATE_MESSAGES);
  if (!actions.show && !actions.reject) return null;
  const busy = deciding !== null;
  return (
    <WriteOnly>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {actions.reject && (
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide("reject")}>
          <X size={12} aria-hidden /> {deciding === "reject" ? t("rejecting") : t("reject")}
        </Button>
      )}
      {actions.show && (
        <Button variant="primary" size="sm" disabled={busy || dirty} onClick={() => onDecide("approve")}>
          <Check size={12} aria-hidden /> {deciding === "approve" ? t("showing") : t("showOnSite")}
        </Button>
      )}
    </div>
    </WriteOnly>
  );
}

/** My Tours' status column: the work status while a version is written (or failed / held), then its site state
 *  instead of "Ready" (the work status stays when CIS sent no site state). */
export function VersionStatusBadge({ version }: { version: Version }) {
  const work = tourWorkStatus(version);
  if (work !== "done" || !siteStateOf(version)) return <WorkStatusBadge status={work} />;
  return <SiteStateBadge version={version} />;
}

type Toaster = { success: (m: string) => void; error: (m: string) => void };

/** The approve / reject mutation of My Tours: approve asks first (the text goes public), then both refresh the list and
 *  the open version and say what happened. */
export function useSiteDecision({ confirm, toast, lang }: {
  confirm: (request: ConfirmRequest) => Promise<string | null>; toast: Toaster; lang: UiLang;
}): { decide: (v: Version, action: SiteDecision) => Promise<void>; deciding: SiteDecision | null } {
  const t = useT(SITE_STATE_MESSAGES);
  const tErr = useT(ERROR_MESSAGES);
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (vars: { versionId: string; action: SiteDecision }) => decideVersion(vars.versionId, vars.action),
    onSuccess: async (_r, vars) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["my-versions"] }),
        qc.invalidateQueries({ queryKey: ["my-version-detail", vars.versionId] }),
      ]);
      toast.success(t(vars.action === "approve" ? "shownToast" : "rejectedToast"));
    },
    onError: (e) => toast.error(plainError(e, tErr("unknown"), lang)),
  });
  async function decide(v: Version, action: SiteDecision) {
    if (action === "approve") {
      const ok = await confirm({
        title: t("confirmShowTitle", v.aa_name || ""),
        body: t("confirmShowBody"),
        confirmLabel: t("confirmShowAction"),
        testId: "site-approve-confirm",
      });
      if (ok === null) return;
    }
    m.mutate({ versionId: v.id, action });
  }
  return { decide, deciding: m.isPending ? m.variables?.action ?? null : null };
}
