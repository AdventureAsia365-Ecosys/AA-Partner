// web/lib/lifecycle.ts
// AA-942 (card CRM-14) — Settings > Data and privacy: the shapes of GET /crm/v1/lifecycle and GET /crm/v1/trash, and
// the pure helpers the page uses to word them (the API returns codes and numbers only; EN default, VI optional).

import { formatDate, type DateLocale } from "./dates";
import { fmt, t, type Lang, type MessageKey } from "./i18n";

export type RuleWindow = "until_deleted" | "days" | "months" | "with_parent" | "setting";

export interface Rule {
  code: string;
  window: RuleWindow;
  amount: number | null;
  mechanism: string;
  enforced_by: string;
  setting: "trash_days" | "auto_archive_months" | null;
}

export interface LifecycleSettings {
  trash_days: number;
  auto_archive_months: number;
}

export interface Hold {
  hold_id: string;
  scope: "tenant" | "trip" | "traveler";
  subject_id: string | null;
  reason_code: string;
  status: "active" | "released";
  placed_by_aa: boolean;
  created_at: string;
  released_at: string | null;
}

export interface LifecycleRun {
  kind: string;
  dry_run: boolean;
  counts: Record<string, number>;
  at: string;
}

export interface Offboarding {
  request_id: string;
  status: "requested" | "export_ready" | "erasing" | "erased" | "cancelled" | "failed";
  // AA-941 (crm-011): an agency deletion ("offboard") or an export only, raised by the owner or by AA; an AA-raised
  // request waits for the owner's Confirm / Decline. Optional: an API without crm-011 code omits them.
  purpose?: "offboard" | "export_only";
  raised_by?: "aa" | "owner";
  awaiting_owner?: boolean;
  dry_run_counts: Record<string, number>;
  export_waived: boolean;
  export_ready: boolean;
  export_expires_at: string | null;
  export_downloaded_at: string | null;
  executed_at: string | null;
  backup_purge_by: string | null;
  failure_class: string | null;
  created_at: string;
  // AA-967 (crm-026): a confirmed deletion waits for its cool-off (erase_not_before; the owner may still cancel);
  // verified_at = the post-erase verification passed. Optional: an API before AA-967 omits them.
  confirmed?: boolean;
  erase_not_before?: string | null;
  verified_at?: string | null;
  // AA-1398: after the erase, the accounting records AA deleted and the export the owner keeps (null: none).
  receipt?: {
    accounting?: { records: string[]; export_downloaded_at: string; notice: string; years?: number } | null;
  };
}

/**
 * AA-1398: the years an agency keeps its accounting records, as the API reads them from the CRM setting
 * ``crm.retention.accounting_years`` (``accounting_retention_years`` on the trip view, GET /lifecycle, GET
 * /lifecycle/offboarding and the accounting 409s). Only an older API omits it: then the setting's floor, the longest
 * period of the Vietnamese Accounting Law (Art. 41(5)), never a shorter number.
 */
export const ACCOUNTING_YEARS_FLOOR = 10;

export function accountingYears(source: unknown): number {
  const years = (source as { accounting_retention_years?: unknown } | null | undefined)?.accounting_retention_years;
  return typeof years === "number" && Number.isInteger(years) && years >= ACCOUNTING_YEARS_FLOOR ? years : ACCOUNTING_YEARS_FLOOR;
}

/** AA-1398: the offboarding refusals about accounting records -> the sentence the panel shows (else the generic one). */
export function offboardingRefusal(detail: string): MessageKey {
  if (detail === "deletion_dry_run") return "data.dryRun";
  if (detail === "accounting_export_required") return "data.off.accountingWaive";
  if (detail === "accounting_export_not_downloaded") return "data.off.accountingDownload";
  if (detail === "accounting_export_stale") return "data.off.accountingStale"; // a record written after the export
  return "data.error";
}

/** AA-1096 L4: the range of each window the owner may pick, set by AA on the platform (an API before it omits it). */
export interface SettingRanges {
  trash_days: { min: number; max: number };
  auto_archive_months: { min: number; max: number };
}

/** The ranges of ``view`` or, from an API before AA-1096 L4, the column bounds. */
export function settingRanges(view: { setting_ranges?: SettingRanges }): SettingRanges {
  return view.setting_ranges ?? { trash_days: { min: 1, max: 30 }, auto_archive_months: { min: 12, max: 120 } };
}

/** The bounds of a window's number input: the platform range, widened to the agency's current value when AA narrowed
 *  the range since (the API accepts an unchanged value, so the form still saves the other window). */
export function inputRange(range: { min: number; max: number }, current: number): { min: number; max: number } {
  return { min: Math.min(range.min, current), max: Math.max(range.max, current) };
}

export interface LifecycleView {
  rules: Rule[];
  settings: LifecycleSettings;
  setting_ranges?: SettingRanges;
  lost_reasons: string[];
  archive_reasons: string[];
  hold_reasons: string[];
  deletion_dry_run: boolean;
  /** AA-1336: false when the daily run leaves this agency's unmatched e-mail alone (the pilot agency); absent on an
   *  older API. */
  unmatched_sweep?: boolean;
  backup_purge_days: number;
  offboarding_cool_off_hours?: number; // AA-967
  role: "owner" | "agent" | "assistant";
  holds?: Hold[];
  runs?: LifecycleRun[];
  archived_inactive?: { traveler_id: string; display_name: string; archived_at: string }[];
  offboarding?: Offboarding | null;
  /** AA-1398: the kinds of accounting record the agency holds (export required); absent on an older API. */
  accounting_records?: string[];
  /** AA-1398: the years the agency keeps them (the CRM setting; read it with accountingYears). */
  accounting_retention_years?: number;
}

/** AA-1336: after how many days without a message unmatched e-mail goes to the trash; null when none goes there by itself
 *  (AA has deletion on a dry run, or the daily run skips this agency), and when the API does not say that it does. */
export function unmatchedKeptDays(view: Pick<LifecycleView, "rules" | "deletion_dry_run" | "unmatched_sweep">): number | null {
  return view.deletion_dry_run || view.unmatched_sweep !== true ? null : (view.rules.find((r) => r.code === "unmatched_messages")?.amount ?? null);
}

export type TrashKind = "trip" | "traveler" | "task" | "note" | "document" | "conversation";

export interface TrashItem {
  kind: TrashKind;
  id: string;
  label: string | null;
  deleted_at: string;
  deleted_by: string | null;
  purge_after: string;
}

/** AA-1336: one page of GET /crm/v1/trash. The three page fields are absent from an API older than them. */
export interface TrashPage {
  items: TrashItem[];
  total?: number;
  offset?: number;
  limit?: number;
}

/** AA-1336: the start of a trash page from its URL value (`?trash_from=200`); anything else is the first page. */
export function trashFrom(raw: string | string[] | undefined): number {
  return typeof raw === "string" && /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
}

/** AA-1336: the line and the neighbour pages under a trash longer than one page; null when everything is shown. */
export function trashPager(page: TrashPage): { from: number; to: number; total: number; prev: number | null; next: number | null } | null {
  const offset = page.offset ?? 0;
  const limit = page.limit ?? page.items.length;
  const to = offset + page.items.length;
  const total = page.total ?? to;
  if (page.items.length === 0 || total <= page.items.length) return null;
  return { from: offset + 1, to, total, prev: offset > 0 ? Math.max(0, offset - limit) : null, next: to < total ? to : null };
}

export const OPEN_OFFBOARDING = ["requested", "export_ready", "erasing", "failed"] as const;

/** "How long" for one rule, in the page's language; the agency's own value for a setting rule. */
export function ruleWindow(rule: Rule, settings: LifecycleSettings, lang: Lang): string {
  if (rule.window === "setting" && rule.setting) {
    return fmt(t(lang, `data.window.${rule.setting}` as MessageKey), { n: settings[rule.setting] });
  }
  if (rule.window === "days" || rule.window === "months") {
    return fmt(t(lang, `data.window.${rule.window}` as MessageKey), { n: rule.amount ?? 0 });
  }
  return t(lang, `data.window.${rule.window}` as MessageKey);
}

/** Total rows a dry run would remove (the counts of every table, the document objects aside). */
export function totalCount(counts: Record<string, number>): number {
  return Object.entries(counts)
    .filter(([k]) => k !== "document_object" && !k.endsWith("_unlinked"))
    .reduce((sum, [, n]) => sum + (Number.isFinite(n) ? n : 0), 0);
}

/** The typed confirmation of an agency erase: the agency id, exactly (spaces trimmed, case ignored). */
export function confirmsErase(typed: string, tenantId: string): boolean {
  return typed.trim().toLowerCase() === tenantId.toLowerCase() && tenantId.length > 0;
}

/**
 * Which offboarding step the owner can take next. A failed request means the database refused the erase and deleted
 * nothing; the agency is active again (the owner can see this page), so the owner reads the code and cancels.
 */
export function offboardingStep(
  o: Offboarding | null | undefined,
): "request" | "aa_request" | "wait_export" | "confirm" | "scheduled" | "export_ready" | "running" | "failed" | "done" {
  if (!o || o.status === "cancelled") return "request";
  if (o.awaiting_owner) return "aa_request";
  if (o.purpose === "export_only") {
    // An export AA raised and the owner confirmed: download it; it never erases (close it with Cancel).
    if (o.status === "requested") return "wait_export";
    if (o.status === "failed") return "failed";
    return "export_ready";
  }
  if (o.status === "erased") return "done";
  // AA-967: confirmed, waiting for the cool-off to end (the agency works as usual; Cancel stays open).
  if ((o.status === "requested" || o.status === "export_ready") && o.erase_not_before) return "scheduled";
  if (o.status === "erasing") return "running";
  if (o.status === "failed") return "failed";
  if (o.status === "requested" && !o.export_waived) return "wait_export";
  return "confirm";
}

/** AA-967: the dry-run report of an agency deletion: the tables with rows, largest first (document objects last). */
export function deletionReport(counts: Record<string, number>, limit = 12): { table: string; n: number }[] {
  return Object.entries(counts)
    .filter(([k, n]) => n > 0 && !k.endsWith("_unlinked") && !k.endsWith("_kept"))
    .map(([table, n]) => ({ table, n }))
    .sort((a, b) => b.n - a.n || a.table.localeCompare(b.table))
    .slice(0, limit);
}

/** AA-941: the heading of an AA-raised request the owner must answer. */
export function aaRequestKey(o: Offboarding): MessageKey {
  return o.purpose === "export_only" ? "data.aa.export" : "data.aa.deletion";
}

/** The trip delete blockers the API names (crm-010 ledger + AA-1398 accounting records), in its display order. */
export const TRIP_BLOCKERS = ["has_money", "has_signature", "has_commission", "has_supplier_bill", "has_aa_line"] as const;

/** The 409 detail of a refused trip delete -> the message key the trip page shows (a blocker: "Cancel trip" instead;
 * a legal hold: wait for its release). */
export function deleteRefusal(detail: string): MessageKey {
  if (detail === "cancellation_pending") return "move.error.cancellation_pending"; // S262 round 3: AA has not confirmed
  return [...TRIP_BLOCKERS, "legal_hold"].includes(detail) ? (`trip.blocked.${detail}` as MessageKey) : "trip.error";
}

/**
 * AA-1398: the sentence the trip page shows instead of Delete when the trip view lists delete blockers (the API orders
 * them, the first one is worded). An open trip is told to cancel instead (the Cancel trip button is beside it); a closed
 * trip (completed, lost, cancelled) stays in the closed list. Null = nothing blocks: Delete is offered.
 */
export function deleteBlockedNote(blockers: readonly string[] | undefined, closed: boolean): MessageKey | null {
  const first = (blockers ?? []).find((b) => (TRIP_BLOCKERS as readonly string[]).includes(b));
  if (!first) return null;
  return (closed ? `trip.kept.${first}` : `trip.blocked.${first}`) as MessageKey;
}

/**
 * AA-1129 (S283 audit row 13): the removal line of one trash item. While deletion is a dry run (`deletion_dry_run`,
 * the environment's switch the lifecycle API reports) nothing is removed for good, so a past date reads "Would have
 * been removed on …" and a future one "Would be removed on …"; with deletion on, a past date means the daily run has not
 * reached it yet. `now` is an ISO instant the server render passes, so the server and the browser word it the same.
 */
export function trashPurgeLine(
  purgeAfter: string,
  dryRun: boolean,
  now: string,
  lang: Lang,
  locale: DateLocale,
): string {
  const due = new Date(purgeAfter).getTime() <= new Date(now).getTime();
  const date = formatDate(purgeAfter, locale, { year: true });
  if (dryRun) return fmt(t(lang, due ? "data.trash.wouldHavePurged" : "data.trash.wouldPurgeOn"), { date });
  return due ? t(lang, "data.trash.purgeDue") : fmt(t(lang, "data.trash.purgeOn"), { date });
}
