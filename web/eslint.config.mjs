import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import {
  ACCENT_TEXT_RULES, BRAND_RULES, DATE_FIELD_RULES, LEGACY_MODULES, MONEY_RULES, SCALE_RULES, STAGED_RULES, brandConfig, kitConfig,
  moneyConfig,
} from "./app/_kit/core/eslint-kit.mjs";

// AA-994 S2b (root ADR 0016 decision 7) — the CRM web's first ESLint config: the Next rules plus the UI kit
// conformance rules shipped with the vendored kit core (app/_kit/core/eslint-kit.mjs, byte-identical to AA-CIS-App
// frontend/app/_kit/core; never edit it here). The `inline` preset (inline style + K tokens) runs at `error` on all
// page code: app/** and the shared CRM components under components/**: no raw <main> / <table> / dialog, no
// hard-coded colour, no hand-styled <button>, no var(--aa-*) string, no --aa-* definition from JS, no className.
// The vendored core is exempt (it is where the raw elements belong); app/_kit/local/** (the CRM shell and the theme
// binding) is linted like page code. lib/ (helpers) and tests/ are covered by the Next rules only.
//
// Existing violations (of these and of the Next rules) are frozen in eslint-suppressions.json (ESLint bulk
// suppressions). The file may only shrink: CI ("Web Build") runs `eslint --prune-suppressions`, fails when the
// committed file differs from the pruned one, and fails when an entry grows against the base branch
// (app/_kit/core/check-kit-copy.mjs --suppressions; a new entry only for a deleted/renamed file's violations). After
// fixing violations: npx eslint --prune-suppressions. Never run --suppress-all to hide a new violation, and never
// switch a kit rule off inline (`eslint-disable… aa-kit/…` or a bare `eslint-disable`): CI fails on it
// (check-kit-copy.mjs --no-kit-disable). Disables that name other rules (react-hooks/…) stay allowed.
//
// AA-1036 (R3 slice 1): the Content studio moved from portal/ into the route group app/(studio)/, so its legacy
// primitive layer (the portal's ui.tsx) now resolves to app/(studio)/portal/_components/ui. The kit core's built-in
// LEGACY_MODULES only knows the old portal path, and isModule() matches an exact path or a "/"-suffix, so
// aa-kit/no-legacy-kit is given the moved path here (the core stays byte-identical to the CIS canonical copy).
// The studio's existing imports of it are frozen in eslint-suppressions.json under their new paths; new ones fail.
//
// AA-1201 (S306): the staged kit scale rules 12 `no-raw-font-size` and 13 `no-raw-spacing` (SCALE_RULES) are on: a raw
// font size or spacing length (`fontSize: 13`, `padding: "10px 14px"`) is refused in new page code; the uses that
// existed when they were switched on are frozen in eslint-suppressions.json and only shrink (the codemod slices, kit
// TYPE / TEXT / SPACE / space()). CI's "Suppressions do not grow" lets a rule this change switches on start its baseline
// once (scripts/kit-new-rules.mjs).
// AA-1227 / AA-1228 (S309, S300 UI audit P1-01 / P1-04): every path that renders UI is in the kit lint with every rule.
// The staged rule 8 `no-raw-form-control` (STAGED_RULES) is on: a raw <input> / <select> / <textarea> is refused in new
// code (the kit Field + Input, Select, Textarea, Checkbox, Radio, DateField); the 233 existing uses were frozen in
// eslint-suppressions.json when it was switched on and only shrink (the form codemod slices). Rule 14 `no-brand-object`
// (BRAND_RULES: no raw BRAND palette; the theme-aware K) is on with no use left, and alone (brandConfig) on lib/ and the
// root .ts files. app/_kit/local/** (the shell) was already page code here; only the vendored core stays out.
// S309 UAT (axe color-contrast on every /staff page): rule 10 `no-accent-text` (ACCENT_TEXT_RULES, brand gold as text is
// 2.49:1 on white) is on for the AA staff console (its shell and pages), which has no use left. The rest of the app
// still has uses; switching it on there is a follow-up with its own frozen baseline.
// AA-1248 (S310, S300 UI audit P2-14): rule 15 `no-raw-money` (MONEY_RULES: no money formatted by hand; the kit Money,
// formatUsd / formatMoney, useFormat().formatUsd) is on for page code and, through moneyConfig(), for lib/ and the root
// .ts files, with no use left and no suppression (the five local formatters fold onto the kit format).
// AA-1242 (S310, S300 UI audit P2-09): rule 16 `no-native-date-input` (DATE_FIELD_RULES: no type="date"; the kit
// DateField, typed and read back in the UI language) is on for page code with no use left and no suppression.
const STAFF_CONSOLE = ["app/_kit/local/StaffShell.tsx", "app/staff/**/*.{ts,tsx,js,jsx,mjs}"];
const STUDIO_LEGACY_MODULES = [
  ...LEGACY_MODULES,
  { path: "app/(studio)/portal/_components/ui", use: "the kit barrel (PageHeader, Button, Badge, DataTable…)" },
];
const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),

  kitConfig({
    preset: "inline",
    files: ["app/**/*.{ts,tsx,js,jsx,mjs}", "components/**/*.{ts,tsx,js,jsx,mjs}"],
    ignores: ["app/_kit/core/**"],
    rules: {
      "aa-kit/no-legacy-kit": ["error", { modules: STUDIO_LEGACY_MODULES }], ...SCALE_RULES, ...STAGED_RULES, ...BRAND_RULES,
      ...MONEY_RULES, ...DATE_FIELD_RULES,
    },
  }),
  brandConfig({ files: ["lib/**/*.{ts,tsx,js,jsx,mjs}", "*.ts"] }),
  moneyConfig({ files: ["lib/**/*.{ts,tsx,js,jsx,mjs}", "*.ts"] }),
  { files: STAFF_CONSOLE, rules: { ...ACCENT_TEXT_RULES } },
]);

export default eslintConfig;
