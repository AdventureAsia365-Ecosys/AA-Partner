"use client";
// web/components/assistant/PageLink.tsx — AA-704: a link of the panel to a page of the app. In the same route group it
// keeps the page (next/link) and closes the panel; into the other one it is a plain <a> (a full page load), the Content
// studio under its own origin when it has one. Not prefetched: a CRM page is rendered on the server with its reads, and
// most answers are read, not followed.
import Link from "next/link";
import type { ReactNode } from "react";
import { K } from "@/app/_kit";
import type { AssistantArea } from "@/lib/assistant/page";
import { areaOfPath } from "@/lib/landing";

export interface LinkPlace {
  area: AssistantArea;
  studioOrigin: string;
  onNavigate: () => void;
}

const style = { color: K.accentDeep, fontWeight: 600, overflowWrap: "anywhere" } as const;

export function PageLink({ href, place, testId, children }: { href: string; place: LinkPlace; testId?: string; children: ReactNode }) {
  const target = areaOfPath(href.split(/[?#]/)[0]);
  if (target === place.area) {
    return <Link href={href} prefetch={false} onClick={place.onNavigate} data-testid={testId} style={style}>{children}</Link>;
  }
  return <a href={target === "studio" ? `${place.studioOrigin}${href}` : href} data-testid={testId} style={style}>{children}</a>;
}
