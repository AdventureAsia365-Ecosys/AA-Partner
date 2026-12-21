"use client";
// web/components/pipeline/TripHeaderActions.tsx — AA-1329: the trip header's actions (split out of TripPanel). ONE
// primary action, the nearest forward move the API allows (lib/tripTabs primaryMove); the other moves, Mark as lost,
// Cancel trip and Delete trip under More (TripMoreMenu). The kit Button is a vendored CIS copy: the moves keep their
// test-id wrappers (`trip-move-<stage>`, `trip-cancel`), so the specs and the hydration test find them as before.
import type { ReactNode } from "react";
import { Button, SPACE } from "@/app/_kit";
import { TripMoreMenu } from "@/components/pipeline/TripMoreMenu";
import { fmt, t, type Lang } from "@/lib/i18n";
import { stageLabel, type Stage } from "@/lib/pipeline";
import { isBackMove, otherMoves, primaryMove } from "@/lib/tripTabs";

/**
 * AA-1329: the header's actions. ONE primary, the nearest forward move the API allows (a lost trip: Reopen); every
 * other move (back, or a skip ahead), Mark as lost, Cancel trip and Delete trip under More. No More when it is empty.
 */
export function TripHeaderActions({
  stage,
  allowed,
  lang,
  disabled,
  busy,
  canLose,
  cancel,
  onMove,
  onLose,
  deleteControl,
}: {
  stage: Stage;
  /** The moves on offer (none while the trip is frozen). */
  allowed: Stage[];
  lang: Lang;
  disabled: boolean;
  busy: boolean;
  canLose: boolean;
  cancel: { pending: boolean; disabled: boolean; open: () => void } | null;
  onMove: (to: Stage) => void;
  onLose: () => void;
  deleteControl: ReactNode;
}) {
  const primary = primaryMove(stage, allowed);
  const others = otherMoves(stage, allowed);
  const hasMore = others.length > 0 || canLose || cancel !== null || deleteControl !== null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center" }} data-testid="trip-moves">
      {primary && (
        // The kit Button is a vendored CIS copy without a test id: the wrapper carries it (display: contents).
        <span data-testid={`trip-move-${primary}`} data-primary="true" style={{ display: "contents" }}>
          <Button size="sm" variant="primary" disabled={disabled} onClick={() => onMove(primary)}>
            {stage === "lost" ? t(lang, "trip.reopen") : fmt(t(lang, "trip.moveTo"), { stage: stageLabel(lang, primary) })}
          </Button>
        </span>
      )}
      {hasMore && (
        <TripMoreMenu label={t(lang, "tripTabs.more")} ariaLabel={t(lang, "tripTabs.moreLabel")}>
          {others.map((s) => (
            <span key={s} data-testid={`trip-move-${s}`} style={{ display: "contents" }}>
              <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onMove(s)}>
                {fmt(t(lang, isBackMove(stage, s) ? "tripTabs.moveBack" : "trip.moveTo"), { stage: stageLabel(lang, s) })}
              </Button>
            </span>
          ))}
          {canLose && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={onLose}>
              {t(lang, "trip.markLost")}
            </Button>
          )}
          {cancel && <CancelTripItem cancel={cancel} lang={lang} />}
          {deleteControl}
        </TripMoreMenu>
      )}
    </div>
  );
}

/** Cancel trip under More; while AA has not confirmed it, it only opens the cancellation's state ("Ask AA again"). */
function CancelTripItem({ cancel, lang }: { cancel: { pending: boolean; disabled: boolean; open: () => void }; lang: Lang }) {
  return (
    <span data-testid="trip-cancel" data-pending={cancel.pending ? "true" : undefined} style={{ display: "contents" }}>
      <Button size="sm" variant={cancel.pending ? "secondary" : "danger"} disabled={cancel.disabled} onClick={cancel.open}>
        {t(lang, cancel.pending ? "cancelTrip.pendingOpen" : "cancelTrip.open")}
      </Button>
    </span>
  );
}
