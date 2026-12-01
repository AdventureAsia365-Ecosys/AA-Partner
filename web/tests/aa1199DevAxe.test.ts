// AA-1199 — fixes from the Dev axe run of the kit accessibility quick wins (source checks, no DOM).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(WEB, rel), "utf8");

describe("AA-1199 Dev axe fixes", () => {
  it("the bell's unread count on red uses K.onDanger (white on the dark-theme red was 2.80:1)", () => {
    const src = read("components/BellMenu.tsx");
    expect(src).toMatch(/background: K\.danger, color: K\.onDanger/);
    expect(src).not.toMatch(/background: K\.danger, color: K\.onSolid/);
  });

  it("the studio Brand page title is its h1 (axe page-has-heading-one)", () => {
    const src = read("app/(studio)/portal/_components/BrandTab.tsx");
    expect(src).toMatch(/<h1 style=\{\{ fontFamily: serif[^>]*>\{t\("title"\)\}<\/h1>/);
  });
});
