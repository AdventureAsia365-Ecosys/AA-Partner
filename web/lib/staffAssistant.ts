// web/lib/staffAssistant.ts — AA-704: the staff view of the agency assistant's use (API GET /crm/staff/v1/assistant/usage,
// group crm-ops): its types and pure helpers. Numbers only: no question, no answer, no member.
import type { DateLocale } from "./dates";
import type { MessageKey } from "./i18n";

export type UsageBy = "month" | "day";

export interface AssistantUsageRow {
  tenant_id: string;
  agency_name: string | null;
  /** The day (UTC) when the view is by day, else null. */
  day: string | null;
  questions: number;
  answered: number;
  refused: number;
  capped: number;
  not_found: number;
  failed: number;
  unfinished: number;
  cost_usd: string;
}

/** The last finished run of the daily cleanup; a count the run did not reach is null. */
export interface AssistantPurgeRun {
  finished_at: string;
  status: string;
  dry_run: boolean | null;
  reason_code: string | null;
  retention_days: number | null;
  due_count: number | null;
  held_count: number | null;
  deleted_count: number | null;
  failed_count: number | null;
}

export interface AssistantUsage {
  month: string;
  by: UsageBy;
  items: AssistantUsageRow[];
  /** All agencies together, from the month's counter (it keeps the questions already deleted). */
  total: { questions: number; cost_usd: string; reserved_usd: string; cap_usd: string | null };
  retention_days: number;
  purge: AssistantPurgeRun | null;
}

const MONTH = /^(20\d{2})-(0[1-9]|1[0-2])$/;

/** A month from the URL ("2026-12"), else null (the API then opens the current one). */
export function usageMonth(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value && MONTH.test(value) ? value : null;
}

export function usageBy(raw: string | string[] | undefined): UsageBy {
  return (Array.isArray(raw) ? raw[0] : raw) === "day" ? "day" : "month";
}

export function shiftMonth(month: string, step: 1 | -1): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m - 1 + step, 1)).toISOString().slice(0, 7);
}

/** "December 2026" in the reader's locale. */
export function monthLabel(month: string, locale: DateLocale): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
}

export function usageHref(month: string, by: UsageBy): string {
  return `/staff/assistant?month=${month}&by=${by}`;
}

/** The share of the month's cap already spent, in whole percent; null without a cap (a past month, or a cap of 0). */
export function capShare(total: AssistantUsage["total"]): number | null {
  const cap = Number(total.cap_usd);
  if (total.cap_usd === null || !(cap > 0)) return null;
  return Math.round((100 * Number(total.cost_usd)) / cap);
}

/** What the last cleanup run did, in one sentence. */
export function purgeOutcomeKey(run: AssistantPurgeRun): MessageKey {
  if (run.status !== "succeeded") return "staff.assistant.purge.broken";
  if (run.reason_code === "growth_stopped") return "staff.assistant.purge.stopped";
  if (run.reason_code === "window_not_counted") return "staff.assistant.purge.uncounted";
  if (run.reason_code === "dry_run_switched_on") return "staff.assistant.purge.switched";
  return run.dry_run === false ? "staff.assistant.purge.deleted" : "staff.assistant.purge.counted";
}
