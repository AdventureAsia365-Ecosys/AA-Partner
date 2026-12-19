"use client";
// web/app/_kit/local/studio/StudioTopbarParts.tsx
// AA-1450 — the studio's own parts of the one agency top bar (../AgencyTopbar.tsx): the page's crumb and the search
// pill that opens ⌘K. Moved from the studio's PortalTopbar (AA-759; AA-1008 S6f: the kit Pressable for the pill, the kit
// IconButton for the phone icon; studio.css shows the icon instead of the pill below 768 px).

import { usePathname } from "next/navigation";
import { Search } from "lucide-react";
import { Breadcrumb, IconButton, K, Pressable, sans, useT } from "@/app/_kit";
import { pageGroup, pageTitle } from "./portalNav";
import { STUDIO_MESSAGES } from "./studio.messages";

/** The studio page's crumb (<nav group> / <page>, kit Breadcrumb). */
export function StudioCrumb() {
  const t = useT(STUDIO_MESSAGES);
  const pathname = usePathname() ?? "";
  const title = pageTitle(pathname);
  return <Breadcrumb root={t(pageGroup(pathname))} title={title ? t(title) : ""} fontSize={12.5} />;
}

/** The studio's search trigger: a pill that opens ⌘K (an icon below 768 px, studio.css). */
export function StudioSearch({ onOpen }: { onOpen: () => void }) {
  const t = useT(STUDIO_MESSAGES);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <>
      {/* A trigger that looks like a search field: the kit Pressable (no look of its own) with the pill style. */}
      <Pressable
        data-pshell="search-pill"
        onClick={onOpen}
        style={{
          display: "flex", alignItems: "center", gap: 8, maxWidth: 380, flex: 1, minWidth: 0, width: "auto",
          padding: "7px 12px", borderRadius: 999, border: `1px solid ${K.line}`,
          background: K.bg, color: K.muted, fontFamily: sans, fontSize: 13,
        }}
      >
        <Search size={15} style={{ flexShrink: 0 }} />
        <span style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {t("searchPill")}
        </span>
        <kbd style={{ fontSize: 11, color: K.muted, border: `1px solid ${K.line}`, borderRadius: 6, padding: "1px 6px", background: K.card, flexShrink: 0, fontFamily: sans }}>
          {isMac ? "⌘K" : "Ctrl K"}
        </kbd>
      </Pressable>
      <span data-pshell="search-icon">
        <IconButton variant="plain" size="lg" label={t("search")} title="" onClick={onOpen}>
          <Search size={18} />
        </IconButton>
      </span>
    </>
  );
}
