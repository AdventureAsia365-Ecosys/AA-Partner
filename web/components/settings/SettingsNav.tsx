"use client";
// web/components/settings/SettingsNav.tsx — AA-1335: the settings sub-nav beside every settings page: the groups and
// links the server worked out for the member (lib/settingsNav.ts), the open page marked with aria-current. Beside the
// page it stays in view while the page scrolls; where there is no room for two panes it folds into one button (CSS in
// app/globals.css, so the first paint is already right). Takes words and links only (AA-1238: a kit part later).
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Button, K, RADIUS, SPACE, TYPE } from "@/app/_kit";
import { currentEntry } from "@/lib/settingsNav";

export interface SettingsNavGroup {
  key: string;
  label: string;
  links: { key: string; label: string; href: string }[];
}

export function SettingsNav({ groups, label, menuLabel, menuOnLabel }: {
  groups: SettingsNavGroup[];
  label: string;
  /** The folded button on the index, and on a page ("Settings: {page}"). */
  menuLabel: string;
  menuOnLabel: string;
}) {
  const pathname = usePathname();
  const listId = useId();
  const links = groups.flatMap((g) => g.links);
  const current = currentEntry(links.map((l) => l.href), pathname);
  const page = links.find((l) => l.href === current)?.label;
  // The address the list was opened on: another page folds it again without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  // On a low window the list scrolls on its own: bring the open page's link into its view (the page itself stays put).
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const box = nav.current;
    const link = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !link) return;
    const hidden = link.offsetTop < box.scrollTop || link.offsetTop + link.offsetHeight > box.scrollTop + box.clientHeight;
    if (hidden) box.scrollTop = link.offsetTop - box.clientHeight / 2;
  }, [current]);
  return (
    <nav ref={nav} aria-label={label} data-settings="nav" data-open={open ? "true" : undefined} data-testid="settings-nav">
      <div data-settings="nav-toggle">
        <Button size="md" aria-expanded={open} aria-controls={listId} onClick={() => setOpenOn(open ? null : pathname)} testId="settings-nav-toggle" style={{ maxWidth: "100%" }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{page ? menuOnLabel.replace("{page}", page) : menuLabel}</span>
          <span aria-hidden>{open ? "▴" : "▾"}</span>
        </Button>
      </div>
      <div id={listId} data-settings="nav-list">
        {groups.map((g) => (
          <div key={g.key} role="group" aria-labelledby={`${listId}-${g.key}`} style={{ marginBottom: SPACE.md }}>
            <p id={`${listId}-${g.key}`} style={{ margin: 0, padding: `${SPACE.xs} ${SPACE.sm}`, fontSize: TYPE.caption, fontWeight: 600, color: K.muted }}>
              {g.label}
            </p>
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {g.links.map((l) => {
                const on = l.href === current;
                return (
                  <li key={l.key}>
                    <Link
                      href={l.href}
                      aria-current={on ? "page" : undefined}
                      data-testid={`settings-nav-${l.key}`}
                      style={{
                        display: "block",
                        padding: `${SPACE.xs} ${SPACE.sm}`,
                        borderRadius: RADIUS.sm,
                        fontSize: TYPE.small,
                        fontWeight: on ? 600 : 400,
                        color: on ? K.ink : K.body,
                        background: on ? K.accentTint : "transparent",
                        textDecoration: "none",
                        overflowWrap: "anywhere",
                      }}
                    >
                      {l.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
