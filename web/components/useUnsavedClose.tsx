"use client";
// web/components/useUnsavedClose.tsx — AA-1238: an editor in a dialog, a drawer or a panel asks before it closes with
// changes that are not saved. The kit's leave guard (useLeaveGuard) asks when the page is left; this hook adds the same
// question, in the same words, for the ways an editor closes inside the page (Escape, backdrop, x, Cancel, opening
// another record in it).
//
// `const { ifClean, unsavedDialog } = useUnsavedClose(changed, { saving });` then `onClose={() => ifClean(onClose)}` on
// every way to close, and `{unsavedDialog}` once in the component. Nothing is asked while a save runs or while the
// editor is closed (`open: false`). Close directly after a successful save.
import { useEffect } from "react";
import { useLeaveGuard, useT } from "@/app/_kit";
import { FORM_MESSAGES } from "@/app/_kit/core/form.messages";
import { useConfirm } from "@/app/_kit/core/Modal";

const QUESTION = '[data-testid="unsaved-close-confirm"] button, [data-testid="kit-leave-confirm"] button';

export function useUnsavedClose(changed: boolean, { saving = false, open = true }: { saving?: boolean; open?: boolean } = {}): { ifClean: (go: () => void) => void; unsavedDialog: React.ReactNode } {
  const t = useT(FORM_MESSAGES);
  const dirty = changed && open && !saving;
  const leaveDialog = useLeaveGuard(dirty);
  const { confirm, confirmDialog } = useConfirm();
  // A kit Modal under the question hears Escape too: while a question is open the editor's own close does nothing, so
  // Escape answers the question and does not ask it again.
  const asking = leaveDialog !== null || confirmDialog !== null;

  // The question takes the focus (on "Stay") and gives it back: a key pressed now must not type in the editor under it,
  // send its form with Enter, or stay inside a Drawer's Tab trap.
  useEffect(() => {
    if (!asking) return;
    const before = document.activeElement;
    document.querySelector<HTMLElement>(QUESTION)?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [asking]);

  function ifClean(go: () => void) {
    if (asking) return;
    if (!dirty) return go();
    const question = { title: t("leaveTitle"), body: t("leaveBody"), confirmLabel: t("leave"), cancelLabel: t("stay"), destructive: true, testId: "unsaved-close-confirm" };
    void confirm(question).then((answer) => {
      if (answer !== null) go();
    });
  }

  return { ifClean, unsavedDialog: <>{leaveDialog}{confirmDialog}</> };
}
