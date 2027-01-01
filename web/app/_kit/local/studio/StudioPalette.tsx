"use client";
// web/app/_kit/local/studio/StudioPalette.tsx
// AA-759 / AA-1293 — what the Content studio gives the kit command palette (Ctrl K / ⌘K): its pages, and the agency's
// tours, its content and the Marketplace (the rules are in studioSources.tsx). The two lists are the queries of My Tours
// and My Content, read only once a search starts, so opening the palette sends nothing.

import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CommandPalette, apiGet, useLang, useT } from "@/app/_kit";
import { fetchMyVersions } from "@/app/(studio)/portal/_components/catalogApi";
import { fetchReviews } from "@/app/(studio)/portal/_components/reviewListApi";
import { ROWS_PER_SOURCE, SEARCH_DEBOUNCE_MS, SEARCH_MIN_CHARS, studioPages, studioSources, type PoolHit } from "./studioSources";
import { MY_VERSIONS_KEY } from "./useShellData";
import { STUDIO_MESSAGES } from "./studio.messages";

const TEST_IDS = {
  dialog: "studio-palette", input: "studio-palette-input", row: "studio-palette-row", status: "studio-palette-status",
  refusal: "studio-palette-refusal", notice: "studio-palette-notice",
};

const fetchPool = (q: string) => apiGet<{ data?: PoolHit[] }>(
  `/api/tenant/v1/tours/pool?page_size=${ROWS_PER_SOURCE}&search=${encodeURIComponent(q)}`,
);

export function StudioPalette({ open, onClose, onSearchTours }: {
  open: boolean; onClose: () => void; onSearchTours: (q: string) => void;
}) {
  const t = useT(STUDIO_MESSAGES);
  const lang = useLang();
  const router = useRouter();
  const qc = useQueryClient();
  if (!open) return null;

  const sources = studioSources({
    t, lang, searchTours: onSearchTours,
    versions: () => qc.fetchQuery({ queryKey: MY_VERSIONS_KEY, queryFn: fetchMyVersions }),
    reviews: () => qc.fetchQuery({ queryKey: ["content-reviews"], queryFn: fetchReviews }),
    pool: async (q) => (await qc.fetchQuery({ queryKey: ["palette-pool", q], queryFn: () => fetchPool(q), retry: false })).data ?? [],
  });
  return (
    <CommandPalette
      open onClose={onClose} pages={studioPages(t)} sources={sources}
      minChars={SEARCH_MIN_CHARS} debounceMs={SEARCH_DEBOUNCE_MS}
      words={{ placeholder: t("palettePlaceholder"), label: t("paletteAria") }}
      testIds={TEST_IDS}
      onNavigate={(row) => router.push(row.href)}
    />
  );
}
