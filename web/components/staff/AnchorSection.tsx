"use client";
// web/components/staff/AnchorSection.tsx — AA-1340: a section a link opens by its #id on a page that streams behind
// loading.tsx. The router looks for the id while the loading state is still up, finds nothing and stays at the top, so
// the section brings itself into view when it arrives. The scroll margin clears the console's sticky top bar.
import { useEffect, useRef } from "react";

export function AnchorSection({ id, children }: { id: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.location.hash === `#${id}`) ref.current?.scrollIntoView();
  }, [id]);
  return (
    <div ref={ref} id={id} style={{ scrollMarginTop: 160, minWidth: 0 }}>
      {children}
    </div>
  );
}
