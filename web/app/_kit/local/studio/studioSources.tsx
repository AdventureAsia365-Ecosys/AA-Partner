// web/app/_kit/local/studio/studioSources.tsx
// AA-1293 — what the Content studio gives the kit command palette (Ctrl K / ⌘K): its pages and its three sources,
// without hooks. The component is StudioPalette.tsx.

import { BookOpen, FileText, Globe2, Search } from "lucide-react";
import type { PaletteRow, PaletteSource, Translator, UiLang } from "@/app/_kit";
import { foldText } from "@/app/_kit/core/commandPalette";
import type { Version } from "@/app/(studio)/portal/_components/catalogApi";
import type { ReviewItem } from "@/app/(studio)/portal/_components/reviewListApi";
import { channelName } from "@/app/(studio)/portal/_components/channelLabels";
import { pieceTitleOrTour } from "@/lib/studio/myContent";
import { ROUTES, allEntries } from "./portalNav";
import { STUDIO_MESSAGES } from "./studio.messages";

/** From how many letters the sources are asked. */
// technical-constant: typing behaviour of the search box, the value the studio has always used; no business limit
export const SEARCH_MIN_CHARS = 2;
/** How long the typing pauses before they are asked. */
export const SEARCH_DEBOUNCE_MS = 200;
/** The most rows a source lists. */
export const ROWS_PER_SOURCE = 5;
/** How much of a piece's text is searched: its title and opening. */
const CONTENT_SEARCH_CHARS = 400;

export interface PoolHit { id: string; aa_name: string; country: string | null; duration: string | null }

type StudioT = Translator<typeof STUDIO_MESSAGES.en>;

/** The studio's pages, found by their English and Vietnamese names and their extra words. */
export function studioPages(t: StudioT): PaletteRow[] {
  return allEntries().filter((e) => !e.paletteHidden).map((e) => ({
    key: `page:${e.href}`, label: t(e.label), href: e.href, icon: e.icon,
    keywords: [STUDIO_MESSAGES.en[e.label], STUDIO_MESSAGES.vi[e.label], e.keywords ?? ""]
      .filter((word): word is string => typeof word === "string"),
  }));
}

const has = (text: string | null | undefined, term: string) => foldText(text ?? "").includes(foldText(term));

/** The agency's tours whose name has the term, one row a tour. */
export function myTourRows(versions: readonly Version[], term: string, t: StudioT): PaletteRow[] {
  const tours = new Map<string, Version>();
  for (const v of versions) {
    if (v.published_tour_id && !tours.has(v.published_tour_id) && has(v.aa_name, term)) tours.set(v.published_tour_id, v);
  }
  return [...tours].slice(0, ROWS_PER_SOURCE).map(([id, v]) => ({
    key: `mine:${id}`, label: v.aa_name || t("tour"), sub: [v.country, t("navMyTours")].filter(Boolean).join(" · "),
    icon: <BookOpen size={16} />,
    href: v.tour_id ? `${ROUTES.myTours}?tour_id=${encodeURIComponent(v.tour_id)}` : ROUTES.myTours,
  }));
}

/** The content pieces whose angle, tour or opening has the term, titled as in My Content. */
export function myContentRows(reviews: readonly ReviewItem[], term: string, lang: UiLang): PaletteRow[] {
  return reviews
    .filter((r) => [r.angle?.name, r.tour?.name, r.content_text?.slice(0, CONTENT_SEARCH_CHARS)].some((s) => has(s, term)))
    .slice(0, ROWS_PER_SOURCE)
    .map((r) => ({
      key: `piece:${r.piece_id}`, label: pieceTitleOrTour(r, lang),
      sub: [channelName(r.channel, lang), r.tour?.name].filter(Boolean).join(" · "), icon: <FileText size={16} />,
      href: `${ROUTES.content}?piece=${encodeURIComponent(r.piece_id)}`,
    }));
}

export interface StudioSourceInput {
  t: StudioT;
  lang: UiLang;
  /** Opens the Marketplace's catalog searched for these words. */
  searchTours: (q: string) => void;
  versions: () => Promise<Version[]>;
  reviews: () => Promise<ReviewItem[]>;
  pool: (q: string) => Promise<PoolHit[]>;
}

/** My tours, My content, then the Marketplace's tours with "Search all tours", which stays when that search fails. */
export function studioSources({ t, lang, searchTours, versions, reviews, pool }: StudioSourceInput): PaletteSource[] {
  const tourRow = (hit: PoolHit): PaletteRow => ({
    key: `pool:${hit.id}`, label: hit.aa_name,
    sub: [hit.country, hit.duration].filter(Boolean).join(" · ") || t("navMarketplace"),
    icon: <Globe2 size={16} />, run: () => searchTours(hit.aa_name),
  });
  const allRow = (term: string): PaletteRow => ({
    key: "pool:all", label: t("paletteSearchAll", term), sub: t("navMarketplace"),
    icon: <Search size={16} />, run: () => searchTours(term),
  });
  return [
    { id: "my-tours", title: t("paletteMyTours"), search: async (term) => ({ rows: myTourRows(await versions(), term, t) }) },
    { id: "my-content", title: t("paletteMyContent"), search: async (term) => ({ rows: myContentRows(await reviews(), term, lang) }) },
    {
      id: "tours", title: t("paletteTours"),
      search: async (term) => {
        try {
          return { rows: [...(await pool(term)).map(tourRow), allRow(term)] };
        } catch {
          return { rows: [allRow(term)], notice: t("paletteToursFailed") };
        }
      },
    },
  ];
}
