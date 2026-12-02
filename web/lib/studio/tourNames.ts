// web/lib/studio/tourNames.ts — AA-1220: the studio names a tour for an agency by its name, never by its id.

/** The tours a reallocation suggestion adds or removes, by name (the plan's scored trips carry the names). A tour the
 *  plan no longer scores (it left the agency's list) is counted, not named: its id is never shown. */
export function tourNames(
  ids: readonly string[],
  scores: readonly { trip_id: string; name: string }[],
): { names: string[]; unnamed: number } {
  const byId = new Map(scores.map((s) => [s.trip_id, (s.name ?? "").trim()]));
  const names = ids.map((id) => byId.get(id) ?? "").filter(Boolean);
  return { names, unnamed: ids.length - names.length };
}
