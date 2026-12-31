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
  const atEnd = useRef(true);
  const last = useRef(0);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [count]);
  // The composer under the messages grows (its channel's fields arrive, search results, a notice): the newest message
  // stays in view for a reader who was at the end.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);
  if (!pane) return <>{children}</>;
  return (
    // Focusable, so a long thread scrolls with the keyboard too.
    <div
      ref={box}
      onScroll={(e) => {
        // Only a move up leaves the end: the box may have shrunk between a scroll and its event.
        const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
        if (scrollTop < last.current) atEnd.current = false;
        if (scrollHeight - scrollTop - clientHeight < 8) atEnd.current = true;
        last.current = scrollTop;
      }}
      role="region"
      aria-label={label}
      tabIndex={0}
      data-testid="inbox-thread-scroll"
      style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: SPACE["2xs"] }}
    >
      {children}
    </div>
  );
}
