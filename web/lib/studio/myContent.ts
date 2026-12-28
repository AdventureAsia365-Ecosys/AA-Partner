// web/lib/studio/myContent.ts
// AA-669 — My Content table: the pure rules behind the columns, filters, views and bulk actions. No React and no
// imports, so `node --test` runs lib/myContent.test.ts directly (the AA-761 pattern). Shapes follow GET
// /v1/content-writing/reviews (CIS fetch_review_list: tenant-safe, no gate data); `published_at` / `published_url`
// come from the request's live post (CIS AA-669: any piece of the request, so a rewrite of a published piece keeps
// the row published) and are optional, so this works before that CIS change ships. AA-1036 (R3): the words take the UI
// language (lib.messages.ts), English by default.

import { translator, type Lang } from "@/app/_kit/core/i18n";
import { MY_CONTENT_LIB_MESSAGES } from "./lib.messages";

const tr = (lang: Lang) => translator(MY_CONTENT_LIB_MESSAGES, lang);

/** The fields of a review item these rules read (a subset of reviewListApi.ReviewItem). */
export interface ContentRow {
  piece_id: string;
  request_id: string;
  channel: string;
  ready_state: "ready" | "in_progress" | "not_ready" | string;
  content_text: string | null;
  goal: { key: string; label: string } | null;
  angle: { name: string; formula_fit?: string; best_final_style?: string } | null;
  atom: { text: string; activity_type: string | null } | null;
  tour: { name: string; destination: string } | null;
  route_hub_name: string | null;
  route_segment_count: number | null;
  created_at: string | null;
  published_at?: string | null;
  published_url?: string | null;
  /** The piece whose post is live; differs from piece_id when the post shows an earlier version of the text. */
  published_piece_id?: string | null;
  served_status?: "served" | "paused" | "retired" | null;
  /** AA-990 (CIS D2): the request's part of the tour was rewritten since it was planned (its atom is no longer live):
   *  the request cannot be written again; the tenant starts a new post from Social Posts. Absent = not replaced. */
  atom_replaced?: boolean | null;
}

/** AA-990 — the hint CIS gives when the rewritten tour has exactly one matching part (else null). */
export interface AtomReplacement {
  atom_id: string;
  place: string | null;
  itinerary_day: number | null;
}

export const ATOM_REPLACED_BLOCK = MY_CONTENT_LIB_MESSAGES.en.atomReplacedBlock;

/** AA-990 — the sentence shown on a request whose part of the tour was rewritten (Writer + My Content). */
export function atomReplacedNote(replacement: AtomReplacement | null | undefined, lang: Lang = "en"): string {
  const t = tr(lang);
  const base = t("atomReplaced");
  const place = replacement?.place?.trim();
  if (!place) return `${base}.`;
  const day = replacement?.itinerary_day != null ? t("atomReplacedDay", replacement.itinerary_day) : "";
  return `${base}${t("atomReplacedPlace", place)}${day}.`;
}

/** The table's status (the issue's ready / published / not ready, plus the in-flight write). */
export type ContentStatus = "published" | "ready" | "writing" | "not_ready";

const STATUS_KEY = {
  published: "stPublished",
  ready: "stReady",
  writing: "stWriting",
  not_ready: "stNotReady",
} as const satisfies Record<ContentStatus, keyof typeof MY_CONTENT_LIB_MESSAGES.en>;

export const CONTENT_STATUSES = Object.keys(STATUS_KEY) as ContentStatus[];

/** A content status in words, in the UI language. */
export function contentStatusLabel(s: ContentStatus, lang: Lang = "en"): string {
  return tr(lang)(STATUS_KEY[s]);
}

export function contentStatus(r: Pick<ContentRow, "ready_state" | "published_at">): ContentStatus {
  if (r.published_at) return "published";
  if (r.ready_state === "ready") return "ready";
  if (r.ready_state === "in_progress") return "writing";
  return "not_ready";
}

/** Words of the written text (markdown marks and URLs are not words); null when there is no text yet. */
export function wordCount(text: string | null | undefined): number | null {
  if (text == null) return null;
  const plain = text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[#*_>`~|[\]()-]+/g, " ")
    .trim();
  if (!plain) return 0;
  return plain.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

/** The piece's own headline: its markdown H1 when the text has one, else the angle's name (the headline the tenant
 *  picked; a blog body starts at its first section, so its first `##` is a section heading, never the title: S251
 *  D5). One title everywhere: the list, the drawer, the export file name and the exported page's <title>. */
export function pieceTitle(r: Pick<ContentRow, "content_text" | "angle">, lang: Lang = "en"): string {
  return headline(r) ?? tr(lang)("untitled");
}

/** pieceTitle for a search result: a piece with no H1 and no angle (yet) shows its tour's name, not "Untitled". */
export function pieceTitleOrTour(r: Pick<ContentRow, "content_text" | "angle" | "tour">, lang: Lang = "en"): string {
  return headline(r) ?? (r.tour?.name?.trim() || tr(lang)("untitledPiece"));
}

function headline(r: Pick<ContentRow, "content_text" | "angle">): string | null {
  const heading = r.content_text?.match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/m)?.[1]?.trim();
  if (heading) return heading.length > 120 ? `${heading.slice(0, 117)}…` : heading;
  return r.angle?.name?.trim() || null;
}

/** The angle as a short label for the table: its name, only when it says something the title does not (most
 *  titles ARE the angle's name). Never the angle's writing brief (`formula_fit`, "Hook-Insight-CTA: …"): that is an
 *  internal instruction to the writer, not something to show in the list (S251 D2). Null = nothing to show. */
export function angleLabel(r: Pick<ContentRow, "content_text" | "angle">): string | null {
  const name = r.angle?.name?.trim();
  if (!name) return null;
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const title = pieceTitle(r);
  // A long H1 is cut at 117 characters + "…": an angle name that starts with the cut title says nothing new.
  if (title.endsWith("…") ? norm(name).startsWith(norm(title.slice(0, -1))) : norm(name) === norm(title)) return null;
  return name.length > 80 ? `${name.slice(0, 77)}…` : name;
}

/** A download's file name stem from the piece title: lower case, a-z / 0-9 runs joined by "-", at most 60 chars. */
export function exportFileStem(title: string | null | undefined, fallback = "content"): string {
  const stem = (title ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return stem || fallback;
}

/** An exported HTML page with its <title> set to the piece title (CIS writes a fixed "Blog post"). A page without
 *  a <title> element is returned unchanged. */
export function withDocumentTitle(html: string, title: string): string {
  const esc = title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return html.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc}</title>`);
}

/** "Tour name · Country", without the country when the name already starts with it. */
export function tourLine(t: { name: string; destination?: string | null }): string {
  const dest = (t.destination ?? "").trim();
  if (!dest || t.name.toLowerCase().startsWith(dest.toLowerCase())) return t.name;
  return `${t.name} · ${dest}`;
}

/** Place / topic: the tour, else the route's hub, else the moment's activity type; null when none is known. */
export function placeTopic(r: Pick<ContentRow, "tour" | "route_hub_name" | "route_segment_count" | "atom">): string | null {
  if (r.tour) return tourLine(r.tour);
  if (r.route_hub_name) {
    const n = r.route_segment_count;
    return n ? `${r.route_hub_name} route · ${n} stop${n === 1 ? "" : "s"}` : `${r.route_hub_name} route`;
  }
  const activity = r.atom?.activity_type?.trim();
  return activity ? activity.charAt(0).toUpperCase() + activity.slice(1).replace(/_/g, " ") : null;
}

// ── Filters and views ────────────────────────────────────────────────────────────────────────────

export interface ContentFilters {
  channel: string; // "all" or a channel key
  status: "all" | ContentStatus;
  goal: string; // "all" or a goal label
  /** Which date the range applies to. */
  dateField: "created" | "published";
  from: string; // YYYY-MM-DD, "" = open
  to: string; // YYYY-MM-DD, "" = open (inclusive)
  place: string; // free text over place / topic
}

export const NO_FILTERS: ContentFilters = {
  channel: "all", status: "all", goal: "all", dateField: "created", from: "", to: "", place: "",
};

export type SortRule = { id: string; desc: boolean };

/** The table's sortable columns. A saved view naming another column (the Angle column before S251) drops it. */
export const SORT_COLUMNS: readonly string[] = [
  "title", "channel", "place", "goal", "status", "words", "created", "published",
];

/** A saved view: the filters and the sort. Built-in views are computed (their dates follow today). */
export interface ContentView {
  id: string;
  name: string;
  builtIn: boolean;
  filters: ContentFilters;
  sorting: SortRule[];
}

/** YYYY-MM-DD of a Date in the viewer's local calendar. */
export function ymd(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function monthStart(now: Date): string {
  return ymd(new Date(now.getFullYear(), now.getMonth(), 1));
}

/** The issue's two views plus "All content" and every published piece (AA-1338: the old Publish page's list). */
export function builtInViews(now: Date, lang: Lang = "en"): ContentView[] {
  const t = tr(lang);
  return [
    { id: "all", name: t("viewAll"), builtIn: true, filters: NO_FILTERS, sorting: [{ id: "created", desc: true }] },
    {
      id: "ready-to-publish",
      name: t("viewReady"),
      builtIn: true,
      filters: { ...NO_FILTERS, status: "ready" },
      sorting: [{ id: "created", desc: true }],
    },
    {
      id: "published",
      name: t("viewAllPublished"),
      builtIn: true,
      filters: { ...NO_FILTERS, status: "published" },
      sorting: [{ id: "published", desc: true }],
    },
    {
      id: "published-this-month",
      name: t("viewPublished"),
      builtIn: true,
      filters: { ...NO_FILTERS, status: "published", dateField: "published", from: monthStart(now) },
      sorting: [{ id: "published", desc: true }],
    },
  ];
}

export function hasFilters(f: ContentFilters): boolean {
  return (
    f.channel !== "all" || f.status !== "all" || f.goal !== "all" || f.from !== "" || f.to !== "" ||
    f.place.trim() !== ""
  );
}

/** A local calendar day of an ISO instant (the viewer's day, like the dates the table shows). */
function localDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : ymd(d);
}

export function matchesFilters(r: ContentRow, f: ContentFilters): boolean {
  if (f.channel !== "all" && r.channel !== f.channel) return false;
  if (f.status !== "all" && contentStatus(r) !== f.status) return false;
  if (f.goal !== "all" && (r.goal?.label ?? "") !== f.goal) return false;
  if (f.from || f.to) {
    const day = localDay(f.dateField === "published" ? r.published_at : r.created_at);
    if (!day) return false; // a range on "published" leaves out what is not published
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
  }
  const q = f.place.trim().toLowerCase();
  if (q) {
    const hay = [placeTopic(r), r.tour?.name, r.tour?.destination, r.route_hub_name]
      .filter(Boolean).join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

/** A user view read back from storage: anything malformed falls back to the defaults, never throws. */
export function sanitizeView(raw: unknown): { filters: ContentFilters; sorting: SortRule[] } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fr = (o.filters && typeof o.filters === "object" ? o.filters : {}) as Record<string, unknown>;
  const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");
  const statuses: ContentFilters["status"][] = ["all", "published", "ready", "writing", "not_ready"];
  const status = statuses.includes(fr.status as ContentFilters["status"]) ? (fr.status as ContentFilters["status"]) : "all";
  const filters: ContentFilters = {
    channel: str(fr.channel, "all"),
    status,
    goal: str(fr.goal, "all"),
    dateField: fr.dateField === "published" ? "published" : "created",
    from: day(fr.from),
    to: day(fr.to),
    place: str(fr.place, "").slice(0, 100),
  };
  const sorting = Array.isArray(o.sorting)
    ? (o.sorting as unknown[])
        .filter((s): s is SortRule =>
          !!s && typeof s === "object" && typeof (s as SortRule).id === "string" && typeof (s as SortRule).desc === "boolean" &&
          SORT_COLUMNS.includes((s as SortRule).id))
        .slice(0, 3)
    : [];
  return { filters, sorting };
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────

/** Channels the publish endpoint takes (CIS v1_publish _SUPPORTED_CHANNELS) and the connection each needs. */
export const PUBLISH_CONNECTION: Record<string, "wordpress" | "facebook"> = { blog: "wordpress", facebook: "facebook" };

export interface Connections {
  wordpress: boolean;
  facebook: boolean;
}

/** Why one row cannot be published from the table (null = it can). Held pieces are refused by the API itself
 *  (the tenant never sees why: AA-614), so the table does not try to tell them apart. */
export function publishBlock(r: ContentRow, c: Connections, lang: Lang = "en"): string | null {
  const t = tr(lang);
  const status = contentStatus(r);
  if (status === "published") return t("alreadyPublished");
  if (status !== "ready") return t("notReadyYet");
  if (r.served_status === "retired" || r.served_status === "paused") return t("publishClosed");
  const needs = PUBLISH_CONNECTION[r.channel];
  if (!needs) return t("exportYourself");
  if (!c[needs]) return needs === "wordpress" ? t("connectWp") : t("connectFb");
  return null;
}

/** Bulk publish takes blog pieces only, and only with WordPress connected (the issue's rule); everything else is
 *  counted as skipped so the toast can say how many were left out. */
export function bulkPublishPlan(rows: ContentRow[], c: Connections): { eligible: ContentRow[]; skipped: number } {
  const eligible = rows.filter((r) => r.channel === "blog" && c.wordpress && publishBlock(r, c) === null);
  return { eligible, skipped: rows.length - eligible.length };
}

/** What "Export" downloads for a row: blog as an HTML document, every other channel as text. Null = nothing yet. */
export function exportFormat(r: Pick<ContentRow, "channel" | "content_text">): "html" | "text" | null {
  if (r.content_text == null) return null;
  return r.channel === "blog" ? "html" : "text";
}

/** Why a piece cannot be written again (null = it can). A published piece is refused: the rewrite would become the
 *  request's latest version while the old post stays live, and publishing it would put a second post up for the
 *  same request (review S251). The tenant unpublishes first (the row's Unpublish), then writes again. */
export function regenerateBlock(r: ContentRow, lang: Lang = "en"): string | null {
  const t = tr(lang);
  if (contentStatus(r) === "published") return t("unpublishFirst");
  if (r.ready_state === "in_progress") return t("beingWritten");
  if (r.served_status === "retired" || r.served_status === "paused") return t("closedForTour");
  if (r.atom_replaced) return t("atomReplacedBlock");
  return null;
}

export function canRegenerate(r: ContentRow): boolean {
  return regenerateBlock(r) === null;
}

/** The live post shows an earlier version than the text in the list (a rewrite made before this rule, or through
 *  the API). Unknown (older CIS without published_piece_id) reads false. */
export function liveIsEarlierVersion(r: Pick<ContentRow, "piece_id" | "published_at" | "published_piece_id">): boolean {
  return !!r.published_at && !!r.published_piece_id && r.published_piece_id !== r.piece_id;
}

// ── Publish log (AA-1338: one list) ──────────────────────────────────────────────────────────────

/** The fields of a publish-log row (GET /v1/publish-log) these rules read. */
export interface PublishLogRow {
  publish_id: string;
  piece_id: string;
  request_id?: string | null;
  status: "published" | "unpublished" | string;
  published_at: string | null;
  unpublished_at: string | null;
}

/** A list row with its live post (what Unpublish acts on) and the day its last post was taken down. */
export type WithPost<T, L> = T & { post?: L | null; unpublished_at?: string | null };

/**
 * Put the publish log onto the pieces, so the state and the Unpublish action sit on the piece itself.
 *   - `rows`: every piece, with its live post (the one the piece names, else the newest of its request) or the day
 *     its last post was taken down;
 *   - `others`: live posts no piece of the list stands for (a second live post of a request written again before the
 *     "unpublish first" rule). The list shows them as rows of their own: a live post can always be unpublished.
 * `log` is newest first, as the API sends it.
 */
export function joinPublishLog<T extends ContentRow, L extends PublishLogRow>(
  items: readonly T[], log: readonly L[],
): { rows: WithPost<T, L>[]; others: L[] } {
  const live = log.filter((p) => p.status === "published");
  const claimed = new Set<string>();
  const rows = items.map((it): WithPost<T, L> => {
    const free = live.filter((p) => !claimed.has(p.publish_id));
    const named = it.published_piece_id ?? it.piece_id;
    const post = free.find((p) => p.piece_id === named)
      ?? (it.published_at ? free.find((p) => !!p.request_id && p.request_id === it.request_id) : undefined);
    if (post) {
      claimed.add(post.publish_id);
      // The two reads refresh one after the other: a post the log already has makes the piece published.
      return { ...it, post, published_at: it.published_at ?? post.published_at };
    }
    if (it.published_at) return { ...it, post: null };
    const down = log.find((p) => p.status === "unpublished" && p.piece_id === it.piece_id);
    return { ...it, post: null, unpublished_at: down?.unpublished_at ?? null };
  });
  return { rows, others: live.filter((p) => !claimed.has(p.publish_id)) };
}
