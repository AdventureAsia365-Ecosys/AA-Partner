"use client";
// web/components/useAaSimulatedLabels.ts — AA-1471 (booking.b2b.v1 1.25): AA's label of an invented rehearsal price, by
// tour, for the screens that keep a tour id but no label: the tour pickers, an AA line of a trip and an AA item of the
// builder. Read after the page shows (GET aa/simulated-labels, live from AA through the API's product list), so the page
// never waits for AA; no AA tour = no call, and an answer that does not come leaves the page without labels.
import { useEffect, useState } from "react";
import { bffSend } from "@/lib/bffClient";

export type SimulatedLabels = ReadonlyMap<string, string>;

const NONE: SimulatedLabels = new Map();
/** The API takes at most 50 tours per call; fewer keeps the address short. */
const TOURS_PER_CALL = 40;

/** The calls that cover these tours (each tour once, in a stable order); none without a tour. */
export function simulatedLabelPaths(tourIds: readonly (string | null | undefined)[]): string[] {
  const ids = [...new Set(tourIds.filter((id): id is string => !!id))].sort();
  const paths: string[] = [];
  for (let at = 0; at < ids.length; at += TOURS_PER_CALL) {
    const query = new URLSearchParams(ids.slice(at, at + TOURS_PER_CALL).map((id) => ["source_id", id]));
    paths.push(`aa/simulated-labels?${query}`);
  }
  return paths;
}

export async function readSimulatedLabels(paths: readonly string[]): Promise<SimulatedLabels> {
  const answers = await Promise.all(
    paths.map((path) => bffSend<{ labels?: Record<string, string> }>("GET", path, undefined, { renew: true })),
  );
  return new Map(answers.flatMap((res) => (res.ok ? Object.entries(res.data?.labels ?? {}) : [])));
}

export function useAaSimulatedLabels(tourIds: readonly (string | null | undefined)[] | undefined): SimulatedLabels {
  const [labels, setLabels] = useState<SimulatedLabels>(NONE);
  const key = simulatedLabelPaths(tourIds ?? []).join("\n");
  useEffect(() => {
    if (!key) return;
    let live = true;
    void readSimulatedLabels(key.split("\n")).then((found) => {
      if (live) setLabels(found);
    });
    return () => {
      live = false;
    };
  }, [key]);
  return labels;
}

export function simulatedLabel(labels: SimulatedLabels, tourId: string | null | undefined): string | null {
  return (tourId && labels.get(tourId)) || null;
}

/** " · simulated - rehearsal" behind a tour's name in a picker (an <option> holds text only), else "". */
export function simulatedSuffix(labels: SimulatedLabels, tourId: string): string {
  const label = simulatedLabel(labels, tourId);
  return label ? ` · ${label}` : "";
}
