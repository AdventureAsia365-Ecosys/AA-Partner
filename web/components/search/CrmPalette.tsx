"use client";
// web/components/search/CrmPalette.tsx
// AA-963 (CRM-32, design v3 §2.3 A-00, R35) / AA-1293 — what the CRM gives the kit command palette (Ctrl K / ⌘K): the
// action "New trip" for a member who sees the Pipeline, the member's tabs, and, with search on for the agency, its
// records and Content pieces (the rules are in lib/crmPalette.ts). CrmShell renders it in the ShellFrame's palette slot:
// inside the frame, where usePaletteActions works.

import { useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { CommandPalette, useLang, usePaletteActions, type PaletteRow } from "@/app/_kit";
import { ICONS } from "@/app/_kit/local/AgencySidebar";
import type { ShellSearch } from "@/app/_kit/local/CrmShell";
import { bffSend } from "@/lib/bffClient";
import { crmSources, pageRows, rowTestId, SEARCH_DEBOUNCE_MS } from "@/lib/crmPalette";
import type { MessageKey } from "@/lib/i18n";
import { newTripEn, newTripVi } from "@/lib/i18nNewTrip";
import { hrefVisible, type Role, type Section } from "@/lib/nav";
import type { SearchResult } from "@/lib/search";
import { loadContentPieces } from "@/lib/searchContent";

// Loaded when it is first opened: the drawer is not part of every page.
const NewTripPanel = dynamic(() => import("@/components/pipeline/NewTripDrawer").then((m) => m.NewTripPanel), { ssr: false });

const TEST_IDS = {
  dialog: "crm-search-palette", input: "crm-search-input", row: rowTestId, status: "crm-search-status",
  refusal: "crm-search-refusal", notice: "crm-search-notice",
};

interface Props {
  open: boolean;
  onClose: () => void;
  dict: Record<MessageKey, string>;
  role: Role;
  tabs?: readonly string[] | null;
  /** null: search is off for the agency. */
  search: ShellSearch | null;
}

export function CrmPalette({ open, ...props }: Props) {
  return (
    <>
      {hrefVisible("/pipeline", props.role, props.tabs) && <NewTripAction label={props.dict["newTrip.open"]} />}
      {open && <Palette {...props} />}
    </>
  );
}

/** "New trip" from any page: the same drawer as the Pipeline's button. Like that one it goes with its page: the shell
 *  stays when the browser goes Back, so the drawer is open only on the page it was opened on. */
function NewTripAction({ label }: { label: string }) {
  const lang = useLang();
  const pathname = usePathname();
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  if (openedOn !== null && openedOn !== pathname) setOpenedOn(null);
  usePaletteActions([{
    id: "crm.new-trip", label, keywords: [newTripEn["newTrip.open"], newTripVi["newTrip.open"]],
    icon: <Plus size={16} />, run: () => setOpenedOn(pathname),
  }]);
  return openedOn === pathname ? <NewTripPanel lang={lang} onClose={() => setOpenedOn(null)} /> : null;
}

const sectionIcon = (section: Section) => {
  const Icon = ICONS[section.icon];
  return <Icon size={16} />;
};

function Palette({ onClose, dict, role, tabs, search }: Omit<Props, "open">) {
  const router = useRouter();
  const [session] = useState(() => ({})); // one per opening: the Content pieces are read again at the next one
  const sources = search
    ? crmSources({
        config: search.config, dict, visible: (href) => hrefVisible(href, role, tabs),
        find: (q) => bffSend<SearchResult>("POST", "search", { q }),
        pieces: search.contentEnabled ? () => loadContentPieces(search.tenantId, search.lang, session) : null,
      })
    : [];

  function go(row: PaletteRow & { href: string }) {
    if (row.external) window.location.assign(row.href); // the Content studio: a full page load
    else router.push(row.href);
  }

  const max = search?.config.query_max_chars ?? 0;
  return (
    <CommandPalette
      open onClose={onClose} pages={pageRows(role, tabs, dict, sectionIcon)} sources={sources}
      minChars={search?.config.min_text_chars ?? 0} debounceMs={SEARCH_DEBOUNCE_MS}
      // One letter over the limit, so the API says the term is too long instead of searching a cut one.
      maxLength={max > 0 ? max + 1 : undefined}
      words={{ placeholder: dict[search ? "search.placeholder" : "search.pagesOnly"], label: dict[search ? "search.aria" : "search.pagesOnly"] }}
      testIds={TEST_IDS}
      onNavigate={go}
    />
  );
}
