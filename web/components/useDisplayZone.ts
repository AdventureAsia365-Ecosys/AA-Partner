"use client";
// web/components/useDisplayZone.ts — AA-1355 (S307 finding: the builder printed AA's hold end in UTC): the time zone
// an AA hold time is shown in. The agency's own zone (Settings > Pipeline, tenant_settings.timezone) when the page has
// it; else the browser's zone once hydrated (before that, and when the browser names none, UTC). formatInstant
// labels the zone ("9 Dec 2026, 10:00 am GMT+7"), so the reader always knows which clock it is. Reading the browser's
// zone only after hydration keeps the server and the first client render equal (S262 AA-957: a server time in the
// server's zone and a client time in the browser's failed hydration).
import { useHydrated } from "@/app/_kit";

/** The browser's IANA zone, or null when it names none (pure apart from the Intl read). */
export function browserZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** The zone to show an AA hold time in: the agency's, else the browser's (after hydration), else UTC (pure). */
export function displayZone(agency: string | null | undefined, browser: string | null): string {
  return agency || browser || "UTC";
}

export function useDisplayZone(agency: string | null | undefined): string {
  const hydrated = useHydrated();
  return displayZone(agency, hydrated ? browserZone() : null);
}
