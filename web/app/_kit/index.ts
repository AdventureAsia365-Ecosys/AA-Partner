// web/app/_kit/index.ts
// The CRM web's barrel for the AA UI kit. Pages and components import "@/app/_kit" (server or client: every core
// module with a hook carries "use client"). Deep imports are allowed only in these cases (root ADR 0016
// decision 3; listed so that moving a file between core and local stays local):
//   - app/layout.tsx imports core/tokens.css (no PostCSS here), local/theme (the restore script) and
//     local/ThemeKeeper (re-applies the stored theme when React rebuilds the document).
//   - app/(crm)/layout.tsx imports local/CrmShell by path: the shell imports this barrel, so it is not re-exported.
//   - AA-1036: the Content studio's shell (local/studio/: PortalShell, SessionWatch, portalNav, useShellData) is
//     imported by path for the same reason; studio pages import ROUTES / useCatalog / MY_VERSIONS_KEY from there.
//   - AA-1036 (R3, studio EN/VI): pure modules (lib/studio/*.ts, the *.messages.ts catalogues read by server pages,
//     app/(studio)/_legal) import core/i18n.ts and core/tokens.ts by path: no React, safe on the server, and no
//     "use client" module pulled in through this barrel.
//
// AA-994 S2a (root ADR 0016): ./core is a byte copy of AA-CIS-App frontend/app/_kit/core (full profile), written by
// the root tools/kit/kit-sync.sh and pinned by ../../kit.lock.json; Web Build checks it (integrity: core/check-kit-
// copy.mjs; provenance: api/scripts/check_kit_provenance.py). Never edit a file in ./core: change the kit in
// AA-CIS-App, then sync. ./local holds the CRM's own parts: the theme binding (key `cis_theme`) and the CRM shell
// (imported by path from app/(crm)/layout.tsx, not re-exported here, because the shell itself imports this barrel).

// ── kit core (byte copy of AA-CIS-App frontend/app/_kit/core) ───────────────────────────────────────────────
export * from "./core/tokens";
// Not BRAND, the raw hex palette (AA-1227, kit rule 14 no-brand-object): pages read the theme-aware K tokens.
export { FONT_DISPLAY, FONT_SANS, FONT_MONO, LOGO_SRC, SUPPORT_EMAIL, SITE_URL } from "./core/brand";
export * from "./core/primitives";
export * from "./core/Modal";
export * from "./core/Drawer";
export * from "./core/Toast";
export * from "./core/DataTable";
// AA-966: the KPI tile (Reports and Home tiles).
export { KpiTile } from "./core/KpiTile";
// AA-1395: the agency Today strip on Home (root ADR 0025 d8) is the kit "Needs you now" block.
export { NeedsYouNow, type NeedsYouNowProps } from "./core/NeedsYouNow";
export type { NeedsBand, NeedsQueue, NeedsRow, NeedsSource } from "./core/needsYouNow";
// AA-1036 (R3): the kit card region, first used by the Content studio in place of its legacy Card.
export { Section } from "./core/Section";
// AA-1221 (S300 audit P0-11): the card-level "could not load" with Retry; a failed read never looks empty or all clear.
export { LoadError, type LoadErrorProps } from "./core/LoadError";
// AA-1337: the "more actions" menu of a record's header (client record).
export { RowMenu, type RowMenuItem } from "./core/RowMenu";
// AA-1334: the money worklists: a list's filters kept in the URL (Bookings) and the billing note (My account with AA).
export { FilterBar } from "./core/FilterBar";
// AA-1333: the Inbox keeps its own filters (its page cursor is not the kit's `page`), with the kit's chips.
export { FilterChips } from "./core/FilterChips";
export { Callout } from "./core/Callout";
// AA-952: the kit form controls (Field, Input, Select, Textarea, Checkbox, Radio) for new forms (lint no-raw-form-control).
export * from "./core/FormControls";
// AA-1238: the form hook (errors at their field, the unsaved-changes guard) and the settings page with one Save in a
// sticky footer. components/settings/SettingsPage.tsx is the CRM's own heading on this frame.
export {
  useKitForm, type KitForm, type KitFormHandle, type KitFormOptions, type KitFormResult,
} from "./core/useKitForm";
export type { FieldErrors } from "./core/formState";
export { useLeaveGuard } from "./core/useLeaveGuard";
export { SettingsPage, SettingsSection, type SettingsPageProps, type SettingsSectionProps } from "./core/SettingsPage";
// AA-1219: the enabled currencies (CIS setting, AA-1191): one picker for every currency field, a mark for old values.
export { CurrencySelect, CurrencyNotEnabled, type CurrencySelectProps } from "./core/CurrencySelect";
export { EnabledCurrenciesProvider, useEnabledCurrencies } from "./core/useEnabledCurrencies";
// AA-1240: the one "only <role> can …" state (RoleGate / RoleLockNote) and the read-only hint it hands down
// (WriteOnly hides a write control inside a locked gate).
export { RoleGate, RoleLockNote, type RoleGateAction, type RoleGateNeed, type RoleGateProps } from "./core/RoleGate";
export { ReadOnlyProvider, ReadOnlyNote, WriteOnly, useReadOnly } from "./core/ReadOnly";
export * from "./core/csv";
export * from "./core/savedViews";
export { AiNotice } from "./core/AiNotice";
export { AI_NOTICE_MESSAGES, aiNoticeText, type AiNoticeVariant } from "./core/aiNotice.messages";
export { Providers } from "./core/Providers";
export {
  PageFrame, PageFrameHeader, PageFrameBody, AdminMain, AdminPaneHeader, AdminPaneBody,
} from "./core/PageFrame";
// core/useMediaQuery.ts joined the barrel in AA-994 S2b: the CIS core file is a client module since AA-CIS-App #1083
// (it was left out in S2a because many CRM server components import this barrel and Turbopack refused the build).
export { useMediaQuery, useIsPhone, PHONE_QUERY } from "./core/useMediaQuery";
export { useSidebarCollapsed, useNavGroups } from "./core/useSidebar";
// AA-1036: the Content studio's sidebar groups (moved in from the studio app's barrel).
export { navGroupId } from "./core/sidebarStore";
export { NavGroup } from "./core/NavGroup";
// AA-1008 (S6e): the kit shell frame; the CRM shell (local/CrmShell.tsx) and the studio shell (local/studio/PortalShell.tsx)
// are configurations of it.
export { ShellFrame, useShell, type ShellControls } from "./core/ShellFrame";
// AA-1293 / AA-1294: the command palette, and what a page adds to it and to the `?` list.
export { CommandPalette, type CommandPaletteProps } from "./core/CommandPalette";
export type { PaletteAction, PaletteAnswer, PaletteRow, PaletteSource } from "./core/commandPalette";
export type { Shortcut } from "./core/shortcuts";
export { usePaletteActions, useShortcuts } from "./core/useShortcuts";
export { useHydrated } from "./core/useHydrated";
// AA-1036 (R3): the kit UI-language catalogue (core/i18n.ts) and its React bindings (core/useI18n.ts), first used by
// the Content studio (message files `*.messages.ts` next to its components). The language itself is this app's one
// setting (cookie aa_crm_locale, lib/i18n.ts); the studio's provider is local/studio/StudioLang.tsx.
export {
  defineMessages, translator, missingTranslations, localized, LANGS, DEFAULT_LANG,
  type Lang as UiLang, type Messages, type Translator, type Catalog, type LangStore,
} from "./core/i18n";
export { I18nProvider, useT, useLang, useSetLang, useLocalized, useFormat } from "./core/useI18n";
export type { ThemeChoice, ResolvedTheme } from "./core/theme";
// AA-1237: the kit link (the CRM shell sets next/link once, so Tabs variant="links" navigates on the client).
export { KitLink, KitLinkProvider, type KitLinkComponent, type KitLinkProps } from "./core/KitLink";
// AA-1244 (S300 UI audit P2-11): the label / value rows of a record.
export { Fact, FactList } from "./core/FactList";
// AA-1242: the calendar day field (lint rule 16 no-native-date-input) and the country picker (ISO 3166-1 alpha-2).
export { DateField, dateReadBack } from "./core/DateField";
export { CountrySelect, type CountrySelectProps } from "./core/CountrySelect";
export { countryName, isCountryCode } from "./core/country";
// AA-1243: pick a tour by name (the proposal builder).
export { TourPicker, type TourOption, type TourPickerProps } from "./core/TourPicker";
// AA-1248: money in the one rule (lint rule 15 no-raw-money): the Money element and its formatters.
export { Money } from "./core/Money";
export { formatMoney, formatNumber, formatUsd, type MoneyForm, type MoneyOptions } from "./core/format";

// ── CRM-local ────────────────────────────────────────────────────────────────────────────────────────────────
export { useThemeChoice, useResolvedTheme, useChartColors } from "./local/useTheme";
// AA-1036 (R3 slice 1): the Content studio's fetch helpers for its BFF (/api/tenant/*), moved in with the studio
// (./local/studio/: its shell too, imported by path from app/(studio)/portal/layout.tsx: the shell imports this barrel).
export * from "./local/studio/api";
