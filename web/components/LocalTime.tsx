"use client";
// web/components/LocalTime.tsx — AA-1105, AA-1340: an instant in the reader's own time zone (an Academy retake time, a
// staff session's start and end), also inside a server component. The server render (and the first client render, so
// hydration matches) prints it in UTC, labelled; the browser then prints it in its own zone. No instant prints a dash.
import { useDisplayZone } from "@/components/useDisplayZone";
import { formatInstant, type DateLocale } from "@/lib/dates";

export function LocalTime({ iso, locale }: { iso: string | null; locale: DateLocale }) {
  const zone = useDisplayZone(null);
  if (!iso) return "—";
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {formatInstant(iso, locale, zone)}
    </time>
  );
}
