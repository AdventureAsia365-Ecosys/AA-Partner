"use client";
// web/components/useConfirm.tsx — AA-1218: one confirm step for the CRM's and the Content studio's money, legal,
// publish and delete actions, built on the kit `ConfirmModal` (the kit's own confirm, never `window.confirm`).
//
// `const { confirm, dialog } = useConfirm();` then `const reason = await confirm({...}); if (reason === null) return;`
// and render `{dialog}` once in the component. The promise resolves with the trimmed reason ("" when the request asks
// for none) when the person confirms, and with null when they cancel, press Escape or click outside the dialog.
// The dialog closes as soon as the person confirms; the action reports its own result (toast or page message), as it
// did before the confirm step existed.
//
// Escape cancels only this dialog: a capture listener answers it first and stops the key, so a Drawer or Modal under
// the dialog (they listen on window too) does not close with it and lose what the person was editing.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmModal } from "@/app/_kit";

export type ConfirmRequest = {
  title: string;
  /** What happens, naming the object and the consequence ("Reject the 540.00 USD refund on this trip?"). */
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red action: erases, revokes, stops something clients see. */
  destructive?: boolean;
  /** Ask for a reason; `required` blocks the action until one is typed. */
  reason?: { label: string; required?: boolean; placeholder?: string; maxLength?: number };
  testId?: string;
};

type Pending = ConfirmRequest & { resolve: (value: string | null) => void };

export function useConfirm(): { confirm: (request: ConfirmRequest) => Promise<string | null>; dialog: ReactNode } {
  const [pending, setPending] = useState<Pending | null>(null);
  // The open request, read by the handlers below so a second open never resolves the first one twice.
  const current = useRef<Pending | null>(null);

  const confirm = useCallback(
    (request: ConfirmRequest) =>
      new Promise<string | null>((resolve) => {
        current.current?.resolve(null);
        const next = { ...request, resolve };
        current.current = next;
        setPending(next);
      }),
    [],
  );

  const settle = useCallback((value: string | null) => {
    const open = current.current;
    current.current = null;
    setPending(null);
    open?.resolve(value);
  }, []);

  const isOpen = pending !== null;
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      settle(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isOpen, settle]);

  const dialog = (
    <ConfirmModal
      open={pending !== null}
      onClose={() => settle(null)}
      onConfirm={(reason) => settle(reason)}
      title={pending?.title ?? ""}
      body={pending?.body}
      confirmLabel={pending?.confirmLabel}
      cancelLabel={pending?.cancelLabel}
      destructive={pending?.destructive}
      reason={pending?.reason}
      testId={pending?.testId ?? "confirm-dialog"}
    />
  );
  return { confirm, dialog };
}
