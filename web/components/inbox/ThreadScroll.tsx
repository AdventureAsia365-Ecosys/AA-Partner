"use client";
// web/components/inbox/ThreadScroll.tsx — AA-1333: where the messages of a thread stand. In the Inbox pane they scroll
// on their own, from the newest one, so the composer under them is always on screen; on the trip page they are part of
// the page as before.
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { SPACE } from "@/app/_kit";

const PANE: CSSProperties = { display: "flex", flexDirection: "column", gap: SPACE.md, flex: 1, minHeight: 0 };
const PAGE: CSSProperties = { display: "grid", gap: SPACE.md };

/** The column of a thread and its composer: as tall as the pane, or as long as its content. */
export function threadColumn(pane: boolean): CSSProperties {
  return pane ? PANE : PAGE;
}

export function ThreadScroll({ pane, label, count, children }: { pane: boolean; label: string; count: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [count]);
  if (!pane) return <>{children}</>;
  return (
    // Focusable, so a long thread scrolls with the keyboard too.
    <div ref={box} role="region" aria-label={label} tabIndex={0} data-testid="inbox-thread-scroll" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: SPACE["2xs"] }}>
      {children}
    </div>
  );
}
