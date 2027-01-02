"use client";
// web/components/staff/StaffAppsMenu.tsx — AA-1390 (root ADR 0025 decision 6): the "Apps" menu of the staff console's
// top bar: this console, CIS and Booking, with what waits for the person in each. Modelled on AA-Booking AppsMenu.tsx.
// The number is the total of the same rows Today shows (lib/peerRows.ts), from the same read (StaffPeers.tsx), which the
// menu starts only when it opens and Today has not. "–" while it is loading, not known or only partly known; never a 0
// the app did not say. An app the person has no access to is left out. This console has no number of its own here.
import { ExternalLink, LayoutGrid } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Button, K, RADIUS, SPACE, TEXT } from "@/app/_kit";
import { bellPanelPlacement } from "@/lib/bell";
import { fmt, t, type Lang } from "@/lib/i18n";
import { peerMenu } from "@/lib/peerRows";
import { srOnly } from "@/components/clients/RevealField";
import { useStaffPeers, type StaffPeersValue } from "./StaffPeers";

type Placement = ReturnType<typeof bellPanelPlacement>;

const ROW: CSSProperties = { ...TEXT.small, display: "flex", alignItems: "center", gap: SPACE.sm, minHeight: 40, padding: `${SPACE.sm} ${SPACE.lg}`, boxSizing: "border-box" };

/** Right-aligned under the button, or fixed to the screen where that would leave it on the left (a phone). */
function panelStyle(placement: Placement): CSSProperties {
  const box: CSSProperties =
    placement.mode === "screen"
      ? { position: "fixed", top: placement.top, left: placement.left, right: placement.right }
      : { position: "absolute", top: "100%", right: 0, marginTop: SPACE.sm, width: 260 };
  return { ...box, zIndex: 30, overflow: "hidden", borderRadius: RADIUS.lg, border: `1px solid ${K.line}`, background: K.card, boxShadow: K.elev2 };
}

/** The number in words, read out instead of the figure. */
function waitingText(total: number | null, lang: Lang): string {
  return total === null ? t(lang, "staff.apps.unknown") : fmt(t(lang, "staff.apps.waiting"), { n: total });
}

function AppRows({ peers, lang }: { peers: StaffPeersValue; lang: Lang }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      <li style={ROW} data-testid="staff-apps-crm">
        <span style={{ flex: 1, color: K.ink, fontWeight: 600 }}>{t(lang, "staff.title")}</span>
        <span style={{ ...TEXT.caption, color: K.muted }}>{t(lang, "staff.apps.here")}</span>
      </li>
      {peerMenu(peers.read, peers.hosts).map((entry) => (
        <li key={entry.app} style={{ borderTop: `1px solid ${K.line}` }}>
          <a
            href={entry.href}
            target="_blank"
            rel="noopener noreferrer"
            title={t(lang, "staff.apps.newTab")}
            data-testid={`staff-apps-${entry.app}`}
            style={{ ...ROW, color: K.body, textDecoration: "none" }}
          >
            <span style={{ flex: 1 }}>{t(lang, `staff.apps.${entry.app}`)}</span>
            {entry.total !== undefined && (
              <>
                <span aria-hidden data-testid={`staff-apps-count-${entry.app}`} style={{ color: K.ink, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>
                  {entry.total ?? "–"}
                </span>
                <span style={srOnly}>{waitingText(entry.total, lang)}</span>
              </>
            )}
            <ExternalLink size={14} aria-hidden style={{ flexShrink: 0, color: K.muted }} />
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Without a configured app there is nothing to switch to. */
export function StaffAppsMenu({ lang }: { lang: Lang }) {
  const peers = useStaffPeers();
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({ mode: "anchored" });
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      ref.current?.querySelector("button")?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!peers || (!peers.hosts.cis && !peers.hosts.booking)) return null;

  const toggle = () => {
    if (!open) {
      const r = ref.current?.getBoundingClientRect();
      setPlacement(bellPanelPlacement(r ? { right: r.right, bottom: r.bottom } : null, window.innerWidth));
      peers.ask();
    }
    setOpen(!open);
  };

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <Button variant="ghost" size="sm" onClick={toggle} aria-expanded={open} testId="staff-apps">
        <LayoutGrid size={14} aria-hidden /> {t(lang, "staff.apps.title")}
      </Button>
      {open && (
        <div data-testid="staff-apps-panel" data-placement={placement.mode} style={panelStyle(placement)}>
          <AppRows peers={peers} lang={lang} />
        </div>
      )}
    </div>
  );
}
