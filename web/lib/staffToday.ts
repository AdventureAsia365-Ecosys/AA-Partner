// web/lib/staffToday.ts
// AA-1340 (root ADR 0025 decisions 1 and 2) — the staff console's Today page (/staff): the answer of
// GET /crm/staff/v1/today (api/app/staff_today.py: counts, times and links over every agency, no name and no audit
// event) as kit NeedsYouNow queues, worded here from the row id. The API sends a person the rows of their groups only.
// Pure helpers (tests/aa1340StaffToday.test.ts).

import type { NeedsBand, NeedsQueue } from "@/app/_kit/core/needsYouNow";
import type { TodayRow } from "./agencyToday";
import { t, type Lang, type MessageKey } from "./i18n";
import type { StaffGroup } from "./staffSession";

/** The staff BFF path (lib/staffBff.ts). */
export const STAFF_TODAY_PATH = "today";

export interface StaffTodayAnswer {
  contract: "crm.staff_today.v1";
  generated_at: string;
  rows: TodayRow[];
}

const BANDS: ReadonlySet<string> = new Set(["late", "due_today", "decide", "do", "waiting", "watch"]);

/** The answer when it has the shape the page needs, else null: an empty or foreign body is a failed read, never an
 *  "All clear". */
export function staffTodayAnswer(data: unknown): StaffTodayAnswer | null {
  const d = data as Partial<StaffTodayAnswer> | null;
  if (!d || !Array.isArray(d.rows) || !Number.isFinite(Date.parse(d.generated_at ?? ""))) return null;
  return d as StaffTodayAnswer;
}

function rowLabel(id: string, lang: Lang): string {
  return t(lang, `staff.today.row.${id}` as MessageKey) ?? t(lang, "staff.today.row.unknown");
}

/** The API's rows as kit queues. An unknown band reads as waiting and an unknown id gets a neutral label, so a row of a
 *  newer API still shows; a watch row never counts toward the total. */
export function staffQueues(answer: StaffTodayAnswer, lang: Lang): NeedsQueue[] {
  return answer.rows.map((r) => ({
    kind: "queue",
    id: r.id,
    source: "crm",
    band: (BANDS.has(r.band) ? r.band : "waiting") as NeedsBand,
    label: rowLabel(r.id, lang),
    count: r.count,
    oldestAt: r.oldest_at,
    dueAt: r.due_at,
    countsTowardTotal: r.band !== "watch",
    href: r.href,
  }));
}

/** Where an empty Today points: the ops board for crm-ops, else support access. */
export function staffNextJob(groups: readonly StaffGroup[], lang: Lang): { label: string; href: string } {
  return groups.includes("crm-ops")
    ? { label: t(lang, "staff.nav.ops"), href: "/staff/ops" }
    : { label: t(lang, "staff.nav.support"), href: "/staff/support" };
}
