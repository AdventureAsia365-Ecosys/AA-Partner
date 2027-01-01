// web/lib/crmPalette.ts
// AA-1293 — what the CRM gives the kit command palette (Ctrl K / ⌘K): its pages and its two sources, without React. The
// component is components/search/CrmPalette.tsx. The API decides what a member may find (AA-963); `visible` also drops a
// result that opens a page of a tab the member does not see (AA-1433).

import type { PaletteAnswer, PaletteRow, PaletteSource } from "@/app/_kit/core/commandPalette";
import type { BffResult } from "./bffClient";
import type { MessageKey } from "./i18n";
import { navEn, navVi } from "./i18nNav";
import { visibleSections, type Role, type Section } from "./nav";
import {
  matchContentPieces, noticeOf, paletteGroups, refusalOf,
  type ContentPieceHit, type PaletteGroup, type SearchConfig, type SearchResult,
} from "./search";

type Dictionary = Record<MessageKey, string>;

/** How long the typing pauses before the API is asked. */
export const SEARCH_DEBOUNCE_MS = 250;

/** The member's tabs as page rows, found by their English and Vietnamese names. */
export function pageRows(
  role: Role, tabs: readonly string[] | null | undefined, dict: Dictionary, icon: (section: Section) => PaletteRow["icon"],
): PaletteRow[] {
  return visibleSections(role, tabs).map((s) => ({
    key: `page:${s.key}`, label: dict[s.label], href: s.path, icon: icon(s), keywords: [navEn[s.label], navVi[s.label]],
  }));
}

const rowsOf = (groups: readonly PaletteGroup[], dict: Dictionary): PaletteRow[] =>
  groups.flatMap((g) => g.rows.map((row) => ({ ...row, group: dict[`search.kind.${g.kind}` as MessageKey] })));

/** One answer of POST search, in the words of the page. */
export function searchAnswer(res: BffResult<SearchResult>, dict: Dictionary, visible: (href: string) => boolean): PaletteAnswer {
  if (!res.ok) {
    const refusal = refusalOf(res.detail);
    return { refusal: refusal ? dict[`search.refusal.${refusal}`] : dict["search.error"] };
  }
  const rows = rowsOf(paletteGroups(res.data, [], dict["search.archived"], visible), dict);
  const notice = noticeOf(res.data);
  if (notice) return { rows, notice: dict[`search.notice.${notice}`] };
  // A part of a name finds no client: an empty answer says how clients are found.
  return rows.length === 0 && res.data.kinds.includes("client") ? { rows, notice: dict["search.hint"] } : { rows };
}

export interface SourceInput {
  config: SearchConfig;
  dict: Dictionary;
  visible: (href: string) => boolean;
  /** POST search with the term in the body, never in a URL. */
  find: (q: string) => Promise<BffResult<SearchResult>>;
  /** The member's Content pieces; null when they have no studio of this agency. */
  pieces: (() => Promise<ContentPieceHit[]>) | null;
}

/** The sources: the agency's records, then the Content pieces. Two, so a failed search does not hide the other. */
export function crmSources({ config, dict, visible, find, pieces }: SourceInput): PaletteSource[] {
  const records: PaletteSource = {
    id: "records", title: dict["search.aria"],
    search: async (term) => {
      const res = await find(term);
      // The session ended and the page is reloading: no answer, so no error flashes.
      if (!res.ok && res.redirecting) return new Promise<never>(() => {});
      return searchAnswer(res, dict, visible);
    },
  };
  if (!pieces) return [records];
  const content: PaletteSource = {
    id: "content", title: dict["search.kind.content"],
    search: async (term) => {
      const hits = matchContentPieces(await pieces(), term, config.results_per_kind);
      return { rows: rowsOf(paletteGroups(null, hits, dict["search.archived"]), dict) };
    },
  };
  return [records, content];
}

/** The test id of a row, by its kind: crm-search-row-trip, -page, -action… */
export function rowTestId(row: PaletteRow): string {
  const colon = row.key.indexOf(":");
  return `crm-search-row-${colon > 0 ? row.key.slice(0, colon) : "action"}`;
}
