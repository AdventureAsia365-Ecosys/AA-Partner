"use client";
// AA-1199 (S300 audit Q8): the kit's route error state (Retry renders the segment again; the error goes to the console,
// never on screen).
import { RouteError } from "@/app/_kit/core/RouteStates";

export default function SectionError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} />;
}
