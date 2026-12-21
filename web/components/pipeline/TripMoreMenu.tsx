"use client";
// web/components/pipeline/TripMoreMenu.tsx — AA-1329: the trip header's More menu (moves back, Mark as lost, Cancel
// trip, Delete trip). A disclosure: a kit Button with aria-expanded opens a card of kit Buttons under it. Not the kit
// RowMenu: its items are label-only, and these are the trip's existing controls (each keeps its test id, the delete
// keeps its "kept because" note, Cancel trip keeps its pending state). The card stays in the DOM while closed
// (`hidden`), so the page's server render and its state do not change when it opens. Escape, a click outside, or a
// pick inside closes it; Escape gives the focus back to the button.
import { MoreHorizontal } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, K, RADIUS, SPACE } from "@/app/_kit";

export function TripMoreMenu({ label, ariaLabel, disabled, children }: { label: string; ariaLabel: string; disabled?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector<HTMLButtonElement>("[data-trip-more-trigger] button, button[data-trip-more-trigger]")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} style={{ position: "relative", display: "inline-flex" }}>
      <span data-testid="trip-more" data-trip-more-trigger="" style={{ display: "contents" }}>
        <Button size="sm" variant="secondary" disabled={disabled} aria-expanded={open} aria-controls={id} ariaLabel={ariaLabel} onClick={() => setOpen((o) => !o)}>
          <MoreHorizontal size={14} aria-hidden="true" />
          {label}
        </Button>
      </span>
      <div
        id={id}
        data-testid="trip-more-list"
        hidden={!open}
        // A pick closes the card after its own handler ran (a confirm or a dialog opens on top).
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) setOpen(false);
        }}
        style={{
          position: "absolute",
          top: `calc(100% + ${SPACE.xs})`,
          right: 0,
          zIndex: 30,
          minWidth: 220,
          maxWidth: "min(320px, calc(100vw - 32px))",
          display: open ? "grid" : undefined,
          gap: SPACE.xs,
          justifyItems: "stretch",
          padding: SPACE.sm,
          background: K.card,
          border: `1px solid ${K.line}`,
          borderRadius: RADIUS.md,
          boxShadow: K.elev2,
        }}
      >
        {children}
      </div>
    </div>
  );
}
