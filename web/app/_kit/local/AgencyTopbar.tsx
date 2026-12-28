"use client";
// web/app/_kit/local/AgencyTopbar.tsx
// AA-1450 (AA-1437 part 2) — the one top bar of an agency, rendered by both the CRM shell (CrmShell.tsx) and the
// Content studio shell (studio/PortalShell.tsx). Left: ☰ (below 900 px) and the page's crumb (`lead`). Then the
// search trigger (`search`: each side opens its own palette). Right: the theme switch (light → dark → system), the
// assistant (`assistant`: AA-704, the "Ask" button, absent while the assistant is off for the member), the
// bell (`bell`: a slot, because the CRM bell and the studio activity bell read different feeds) and the account menu:
// the agency and its plan line (or the person's CRM role), Settings, Plan and billing, Switch agency, Sign out, the
// app's one language switch (components/LocaleSwitch.tsx, cookie aa_crm_locale) and the legal links.
// Moved from the studio's PortalTopbar (AA-759, AA-1008 S6f kit buttons, AA-1230 axe label-in-name, AA-1261 Switch
// agency). Responsive rules: app/globals.css on the `data-agency` hooks (loaded on both route groups).

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeftRight, ChevronDown, CreditCard, LogOut, Menu, Monitor, Moon, Settings, Sun } from "lucide-react";
import {
  IconButton, K, ListButton, Pressable, SkeletonBar, SkeletonStyle, TYPE, sans, serif, useT, useThemeChoice,
  type ThemeChoice, type Translator,
} from "@/app/_kit";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import type { MenuLinkKind } from "@/lib/agencyMenu";
import type { DateLocale } from "@/lib/dates";
import { signOutEverywhere } from "@/lib/studio/signOut";
import { STUDIO_MESSAGES, type StudioKey } from "./studio/studio.messages";

type T = Translator<typeof STUDIO_MESSAGES.en>;

/** A link of the account menu; `kind` "app" when it opens the other route group (a plain <a>, a full page load). */
export interface AccountLink {
  href: string;
  kind: MenuLinkKind;
}

export interface AgencyAccount {
  /** The agency's name ("" while it loads: a skeleton instead of a wrong identity, AA-760). */
  name: string;
  /** The line under the name: the plan ("Growth plan") or the person's CRM role. */
  detail: string;
  settings: AccountLink | null;
  /** The one Plan and billing page (lib/plan.ts). */
  plan: AccountLink | null;
  /** The shared agency chooser when the person can open more than one agency. */
  switchHref: string | null;
  /** The legal pages of the side the page is on (opened in a new tab). */
  legal: { href: string; label: string }[];
  /** The person's date locale (the language switch shows it). */
  locale: DateLocale;
}

export interface AgencyTopbarProps {
  lead?: React.ReactNode;
  search: React.ReactNode;
  bell: React.ReactNode;
  /** AA-704: the assistant's button (components/assistant/AssistantAsk.tsx). */
  assistant?: React.ReactNode;
  account: AgencyAccount;
  onOpenMenu: () => void;
  /** The drawer's id and state (the kit ShellFrame), for the menu button's aria-controls / aria-expanded. */
  menuControls?: string;
  menuExpanded?: boolean;
  /** Extra attributes on the menu button's wrapper (the CRM keeps its data-crm="menu-button" hook for the E2E specs). */
  menuButtonProps?: Record<`data-${string}`, string>;
}

export function AgencyTopbar({ lead, search, bell, assistant, account, onOpenMenu, menuControls, menuExpanded, menuButtonProps }: AgencyTopbarProps) {
  const t = useT(STUDIO_MESSAGES);
  return (
    <header
      data-agency="topbar"
      style={{
        height: 56, flexShrink: 0, background: K.card, borderBottom: `1px solid ${K.line}`,
        display: "flex", alignItems: "center", position: "sticky", top: 0, zIndex: 20,
        fontFamily: sans, minWidth: 0, boxSizing: "border-box",
      }}
    >
      <span data-agency="menu-btn" {...menuButtonProps}>
        <IconButton variant="plain" size="lg" label={t("openMenu")} title="" onClick={onOpenMenu}
          aria-controls={menuControls} aria-expanded={menuExpanded}>
          <Menu size={18} />
        </IconButton>
      </span>
      {lead}
      {search}
      <span style={{ flex: 1 }} />
      <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
        <ThemeToggle t={t} />
        {assistant}
        {bell}
        <AccountMenu t={t} account={account} />
      </div>
    </header>
  );
}

// ── Theme switch (light → dark → system) ─────────────────────────────────────
const THEME_OPTIONS: { key: ThemeChoice; label: StudioKey; icon: React.ReactNode }[] = [
  { key: "light", label: "themeLight", icon: <Sun size={16} /> },
  { key: "dark", label: "themeDark", icon: <Moon size={16} /> },
  { key: "system", label: "themeSystem", icon: <Monitor size={16} /> },
];

function ThemeToggle({ t }: { t: T }) {
  const [choice, setChoice] = useThemeChoice();
  const i = Math.max(0, THEME_OPTIONS.findIndex((o) => o.key === choice));
  const cur = THEME_OPTIONS[i];
  const next = THEME_OPTIONS[(i + 1) % THEME_OPTIONS.length];
  return (
    <IconButton
      variant="plain"
      size="lg"
      onClick={() => setChoice(next.key)}
      testId="agency-theme-toggle"
      title={t("themeTitle", t(cur.label), t(next.label))}
      label={t("themeAria", t(cur.label), t(next.label))}
      style={{ color: choice === "system" ? K.muted : K.accent }}
    >
      {cur.icon}
    </IconButton>
  );
}

// ── Account menu ─────────────────────────────────────────────────────────────
function AccountMenu({ t, account }: { t: T; account: AgencyAccount }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <AccountTrigger t={t} name={account.name} open={open} onToggle={() => setOpen((v) => !v)} />
      {open && <AccountPanel t={t} account={account} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** The trigger: the avatar and the agency's name (a skeleton while it loads, AA-760). */
function AccountTrigger({ t, name, open, onToggle }: { t: T; name: string; open: boolean; onToggle: () => void }) {
  // Initials from the words that start with a letter or digit ("Atlas & Hearth" → "AH", not "A&").
  const initials = name.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w)).map((w) => w[0])
    .join("").slice(0, 2).toUpperCase() || "P";
  return (
    <Pressable
      display="inline"
      testId="agency-account-menu"
      onClick={onToggle}
      aria-label={name ? t("accountMenuFor", name) : t("accountMenu")}
      aria-expanded={open}
      aria-haspopup="menu"
      style={{
        gap: 8, padding: "3px 8px 3px 3px", borderRadius: 999,
        border: `1px solid ${K.line}`, background: K.card, fontFamily: sans,
      }}
    >
      {name ? (
        <>
          {/* AA-1230 (S310 axe, label-content-name-mismatch): the initials are drawn by globals.css from
              data-initials (generated content), not a text node: axe counts even an aria-hidden text node as visible
              text, so "AH Atlas & Hearth" did not match the name "Atlas & Hearth, account menu". */}
          <span aria-hidden data-agency="avatar" data-initials={initials} style={{
            width: 28, height: 28, borderRadius: "50%", background: K.accent, display: "grid", placeItems: "center",
            color: K.onAccent, fontWeight: 700, fontSize: 11.5,
          }} />
          <span data-agency="account-name" style={{ fontSize: TYPE.small, fontWeight: 500, color: K.ink, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {name}
          </span>
        </>
      ) : (
        <>
          <SkeletonStyle />
          <SkeletonBar w={28} h={28} r={14} />
          <span data-agency="account-name"><SkeletonBar w={84} h={12} /></span>
        </>
      )}
      <ChevronDown size={14} style={{ color: K.muted2 }} />
    </Pressable>
  );
}

/** The open panel: the agency and its line, the menu of actions (Settings, Plan and billing, Switch agency, Sign out),
 *  then language and the legal links. AA-1450 (S316 live check, axe critical aria-required-children): only the actions
 *  sit inside role="menu" (each a menuitem); the agency line, the language select and the legal links are siblings of
 *  the menu in a plain panel, since a menu may hold menu items only. */
function AccountPanel({ t, account, onClose }: { t: T; account: AgencyAccount; onClose: () => void }) {
  const { name, detail } = account;
  const pathname = usePathname() ?? "/";
  return (
    <div data-agency="account-panel" style={{
      position: "absolute", top: "100%", right: 0, marginTop: 6, width: 232, zIndex: 100,
      background: K.card, border: `1px solid ${K.line}`, borderRadius: 10,
      boxShadow: K.elev2, overflow: "hidden", // AA-1391: a menu, elevation level 2
    }}>
      <div style={{ padding: "10px 14px", borderBottom: `1px solid ${K.line}` }}>
        <div style={{ fontSize: TYPE.small, fontWeight: 600, color: K.ink, fontFamily: serif, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</div>
        {detail && <div data-testid="agency-account-detail" style={{ fontSize: 11, color: K.muted }}>{detail}</div>}
      </div>
      <div role="menu" aria-label={t("account")} data-testid="agency-account-actions">
        {account.settings && (
          <MenuLink link={account.settings} icon={<Settings size={15} />} label={t("navSettings")} onClick={onClose} />
        )}
        {account.plan && (
          <MenuLink link={account.plan} icon={<CreditCard size={15} />} label={t("navBilling")} testId="agency-plan-link" onClick={onClose} />
        )}
        {account.switchHref && (
          // A plain <a>: the chooser is outside both shells (a full page load).
          <a href={account.switchHref} role="menuitem" data-testid="portal-switch-agency" style={menuRow}>
            <span style={{ color: K.muted2, display: "flex" }}><ArrowLeftRight size={15} /></span>
            {t("switchAgency")}
          </a>
        )}
        {/* AA-427 / AA-979: one sign-out for the studio, the CRM and Cognito (the studio cookies are httpOnly, the BFF
            clears them, then the app's sign-out form). */}
        <ListButton role="menuitem" testId="agency-sign-out" onClick={() => { void signOutEverywhere(); }}
          style={{ gap: 10, padding: "9px 14px", color: K.ink3, fontSize: TYPE.small }}>
          <span style={{ color: K.muted2, display: "flex" }}><LogOut size={15} /></span>
          {t("signOut")}
        </ListButton>
      </div>
      <div data-testid="portal-locale" style={{ padding: "8px 14px", borderTop: `1px solid ${K.line}` }}>
        <LocaleSwitch locale={account.locale} label={t("language")} next={pathname} compact example={t("dateExample")} />
      </div>
      {account.legal.length > 0 && (
        <div data-testid="portal-legal-links" style={{ display: "flex", gap: 14, padding: "8px 14px 10px", borderTop: `1px solid ${K.line}`, fontSize: 11 }}>
          {account.legal.map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noopener noreferrer" style={{ color: K.muted, textDecoration: "none" }}>{l.label}</a>
          ))}
        </div>
      )}
    </div>
  );
}

const menuRow: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, width: "100%", padding: "9px 14px",
  border: "none", background: "transparent", cursor: "pointer", color: K.ink3,
  fontSize: TYPE.small, fontFamily: sans, textAlign: "left", textDecoration: "none", boxSizing: "border-box",
};

function MenuLink({ link, icon, label, testId, onClick }: {
  link: AccountLink; icon: React.ReactNode; label: string; testId?: string; onClick: () => void;
}) {
  const body = (<><span style={{ color: K.muted2, display: "flex" }}>{icon}</span>{label}</>);
  if (link.kind === "app") return <a href={link.href} role="menuitem" data-testid={testId} style={menuRow}>{body}</a>;
  return <Link href={link.href} role="menuitem" data-testid={testId} onClick={onClick} style={menuRow}>{body}</Link>;
}
