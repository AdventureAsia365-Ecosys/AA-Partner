// web/lib/dataHub.ts
// AA-1336 — the numbers on the cards of Settings > Data and privacy, each from the same answer its sub-page reads, so a
// card and its page never disagree. Pure: the page passes the answers and the server's clock. A failed read is null and
// stays null (the card shows an error), never a 0.
import { formatDate, type DateLocale } from "./dates";
import { fmt, plural, t, type Lang, type MessageKey } from "./i18n";
import type { LifecycleView, TrashPage } from "./lifecycle";
import { isOpenRequest, type ExportsView, type RequestsView, statusTone } from "./portability";

export const DATA_PAGES = {
  hub: "/settings/data",
  requests: "/settings/data/requests",
  trash: "/settings/data/trash",
  exports: "/settings/data/exports",
  rules: "/settings/data/rules",
} as const;

export interface DataCard {
  value: number | string;
  hint?: string;
  tone?: "danger" | "warning";
}

const earliest = (dates: string[]): string | null => dates.reduce<string | null>((min, d) => (min === null || d < min ? d : min), null);

/** The open requests and the nearest date an answer is due. */
export function requestsCard(view: RequestsView, lang: Lang, locale: DateLocale): DataCard {
  const open = view.requests.filter(isOpenRequest);
  const due = earliest(open.map((r) => r.due_on));
  if (due === null) return { value: 0, hint: t(lang, "dataHub.requests.none") };
  const overdue = open.some((r) => r.overdue);
  const hint = fmt(t(lang, overdue ? "dataHub.requests.overdue" : "dataHub.requests.due"), { date: formatDate(due, locale, { year: true }) });
  return { value: open.length, hint, tone: overdue ? "danger" : undefined };
}

/** The items in the trash and when the next one goes for good. `dryRun` null: the rules could not be read, so the card
 *  promises nothing. The same when the trash is longer than the page that was read: the next one may be further on. */
export function trashCard(page: TrashPage, dryRun: boolean | null, now: string, lang: Lang, locale: DateLocale): DataCard {
  const total = page.total ?? page.items.length;
  if (total === 0) return { value: 0, hint: t(lang, "dataHub.trash.none") };
  if (dryRun) return { value: total, hint: t(lang, "dataHub.trash.dryRun") };
  const next = earliest(page.items.map((i) => i.purge_after));
  if (dryRun === null || next === null || total > page.items.length) return { value: total };
  if (new Date(next).getTime() <= new Date(now).getTime()) return { value: total, hint: t(lang, "dataHub.trash.nextRun") };
  return { value: total, hint: fmt(t(lang, "dataHub.trash.next"), { date: formatDate(next, locale, { year: true }) }) };
}

/** The state of the last export (the API lists the newest first). */
export function exportsCard(view: ExportsView, lang: Lang, locale: DateLocale): DataCard {
  const last = view.exports[0];
  if (!last) return { value: t(lang, "dataHub.exports.none") };
  const scope = t(lang, `data.exp.scope.${last.scope}` as MessageKey);
  return {
    value: t(lang, `data.exp.status.${last.status}` as MessageKey),
    hint: `${scope} · ${formatDate(last.created_at, locale, { year: true })}`,
    tone: statusTone(last.status) === "danger" ? "danger" : undefined,
  };
}

/** The retention rules, and for the owner the legal holds in force (the API tells the other roles of none). */
export function rulesCard(view: LifecycleView, lang: Lang): DataCard {
  const value = view.rules.length;
  if (!view.holds) return { value, hint: t(lang, "dataHub.rules.open") };
  const active = view.holds.filter((h) => h.status === "active").length;
  if (active === 0) return { value, hint: t(lang, "dataHub.rules.noHolds") };
  return { value, hint: plural(lang, "dataHub.rules.holds", active), tone: "warning" };
}
