"use client";
// web/components/BellMenu.tsx — the agency bell in the top bar (AA-950, card CRM-21b; design v3 A-00 "Bell": proposal
// viewed or option chosen, re-hold placed (Fix A3), the client's change request, a hold that failed, the R4 nudge).
// GET /bff/bell lists the signed-in member's unseen events, bundled per (proposal, event) with a count; "Mark all as
// seen" posts /bff/bell/seen. Loaded once when the shell mounts and again on open; no polling (no push in v1).
// AA-1386: on a narrow screen where the right-aligned panel would leave the screen on the left, the panel is placed
// against the screen instead (lib/bell.ts bellPanelPlacement).
import { Bell } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { IconButton, K, LinkButton } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { BELL_PANEL_MARGIN, BELL_PANEL_WIDTH, bellLine, bellPanelPlacement, type BellView } from "@/lib/bell";
import { fmt, type MessageKey } from "@/lib/i18n";

type Placement = ReturnType<typeof bellPanelPlacement>;

/** Where the panel goes, measured from the bell when it opens. */
function placementOf(anchor: HTMLDivElement | null): Placement {
  const r = anchor?.getBoundingClientRect();
  return bellPanelPlacement(r ? { right: r.right, bottom: r.bottom } : null, window.innerWidth);
}

/** The panel box: fixed to the screen on a narrow screen, else right-aligned under the bell. */
function panelStyle(placement: Placement): CSSProperties {
  const box: CSSProperties =
    placement.mode === "screen"
      ? { position: "fixed", top: placement.top, left: placement.left, right: placement.right }
      : { position: "absolute", right: 0, top: 40, width: `min(${BELL_PANEL_WIDTH}px, calc(100vw - ${2 * BELL_PANEL_MARGIN}px))` };
  return { ...box, zIndex: 30, maxHeight: 420, overflowY: "auto", display: "grid", gap: 6, padding: 10, borderRadius: 10, border: `1px solid ${K.line}`, background: K.card, boxShadow: K.elev2 };
}

export function BellMenu({ dict }: { dict: Record<MessageKey, string> }) {
  const [view, setView] = useState<BellView | null>(null);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement>({ mode: "anchored" });

  async function load() {
    const res = await bffSend<BellView>("GET", "bell");
    if (res.ok) setView(res.data);
  }

  // The first read when the shell mounts; the answer is applied only while the bell is still mounted.
  useEffect(() => {
    let live = true;
    void bffSend<BellView>("GET", "bell").then((res) => {
      if (live && res.ok) setView(res.data);
    });
    return () => {
      live = false;
    };
  }, []);

  async function seen() {
    const res = await bffSend<{ seen: number }>("POST", "bell/seen", {});
    if (res.ok) setView({ items: [], unseen: 0 });
  }

  function toggle() {
    if (!open) {
      setPlacement(placementOf(anchorRef.current));
      void load();
    }
    setOpen(!open);
  }

  const unseen = view?.unseen ?? 0;
  const badge = unseen > 99 ? "99+" : String(unseen);
  return (
    <div ref={anchorRef} data-testid="crm-bell" data-unseen={unseen} style={{ position: "relative" }}>
      <IconButton
        title={dict["bell.title"]}
        // AA-1230 (label in name): the name starts with the badge's visible count ("55 unread notifications").
        label={unseen ? fmt(dict["bell.unseen"], { n: badge }) : dict["bell.title"]}
        aria-expanded={open}
        onClick={toggle}
        style={{ position: "relative" }}
      >
        <Bell size={16} />
        {unseen > 0 && (
          <span
            aria-hidden
            style={{ position: "absolute", top: -4, right: -4, minWidth: 16, height: 16, borderRadius: 8, padding: "0 4px", background: K.danger, color: K.onDanger, fontSize: 10, lineHeight: "16px", textAlign: "center" }}
          >
            {badge}
          </span>
        )}
      </IconButton>
      {open && (
        // A disclosure (the bell's aria-expanded controls it), not a modal dialog: the page stays usable around it.
        <div
          role="region"
          aria-label={dict["bell.title"]}
          data-testid="crm-bell-list"
          data-placement={placement.mode}
          style={panelStyle(placement)}
        >
          <strong style={{ fontSize: 13, color: K.ink }}>{dict["bell.title"]}</strong>
          {(view?.items.length ?? 0) === 0 && <span style={{ fontSize: 12.5, color: K.muted }}>{dict["bell.empty"]}</span>}
          {view?.items.map((item, i) => {
            const line = bellLine(item);
            return (
              <Link
                key={i}
                href={`/pipeline/${item.trip_id}`}
                onClick={() => setOpen(false)}
                style={{ fontSize: 12.5, color: K.body, textDecoration: "none", overflowWrap: "anywhere", padding: "4px 0", borderTop: i ? `1px solid ${K.line}` : "none" }}
              >
                {fmt(dict[line.key as MessageKey] ?? line.key, line.vars)}
              </Link>
            );
          })}
          {(view?.items.length ?? 0) > 0 && (
            <span data-testid="crm-bell-seen" style={{ justifySelf: "start" }}>
              <LinkButton onClick={() => void seen()} size="sm" weight="regular">
                {dict["bell.markSeen"]}
              </LinkButton>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
