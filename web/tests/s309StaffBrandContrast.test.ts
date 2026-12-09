// S309 Today UAT (finding F10, axe color-contrast): the AA staff console title "AA staff console" was the brand accent
// #db9628 on the white top bar, 2.49:1 (WCAG AA needs 4.5:1), on every /staff page. It takes the kit's brand text
// token accentDeep now. Source checks plus the contrast of the token pair in both themes (no DOM).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KIT_DARK_CARD, KIT_LIGHT, contrast } from "@/app/_kit/core/brandTheme";

const WEB = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(WEB, rel), "utf8");

/** The value of a token in the light (`:root`) or dark block of tokens.css. */
function token(name: string, theme: "light" | "dark"): string {
  const css = read("app/_kit/core/tokens.css");
  const dark = css.indexOf('[data-theme="dark"]');
  const part = theme === "light" ? css.slice(0, dark) : css.slice(dark);
  const m = new RegExp(`--aa-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(part);
  if (!m) throw new Error(`--aa-${name} (${theme}) not found`);
  return m[1].toLowerCase();
}

describe("S309 staff console brand text", () => {
  it("the title uses K.accentDeep on the card, never the accent", () => {
    const src = read("app/_kit/local/StaffShell.tsx");
    expect(src).toMatch(/<span style=\{\{ fontFamily: serif, fontSize: 17, color: K\.accentDeep \}\}>\s*\{dict\["staff\.title"\]\}/);
    expect(src).not.toMatch(/color: K\.accent\b(?!Deep)/);
    expect(src).toMatch(/background: K\.card,/);
  });

  it("the accent fails on white (the finding) and accentDeep passes 4.5:1 in both themes", () => {
    expect(contrast(KIT_LIGHT.accent, KIT_LIGHT.card)).toBeLessThan(4.5);
    expect(contrast(token("accent-deep", "light"), token("card", "light"))).toBeGreaterThanOrEqual(4.5);
    expect(token("accent-deep", "light")).toBe(KIT_LIGHT["accent-deep"]);
    expect(contrast(token("accent-deep", "dark"), KIT_DARK_CARD)).toBeGreaterThanOrEqual(4.5);
  });

  it("the lint rule no-accent-text guards every staff console file", () => {
    const cfg = read("eslint.config.mjs");
    expect(cfg).toMatch(/const STAFF_CONSOLE = \["app\/_kit\/local\/StaffShell\.tsx", "app\/staff\/\*\*\/\*\.\{ts,tsx,js,jsx,mjs\}"\];/);
    expect(cfg).toMatch(/\{ files: STAFF_CONSOLE, rules: \{ \.\.\.ACCENT_TEXT_RULES \} \}/);
  });
});
