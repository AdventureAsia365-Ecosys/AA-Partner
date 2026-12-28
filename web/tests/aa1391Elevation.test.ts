// AA-1391 (visual refresh v2, direction A+) — the agency app's own cards and popovers use the kit elevation levels
// (K.elev1 cards, K.elev2 popovers, menus and sticky bars; app/_kit/core/tokens.css "Visual refresh v2"), not the
// legacy K.shadowSm / K.shadowMd / K.shadowLg (--aa-shadow-*) values, so the token file stays the one place the depth
// changes. The kit core is not scanned (it is the CIS canonical copy).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const WEB = path.resolve(__dirname, "..");
const ROOTS = ["app/(crm)", "app/(studio)", "app/_kit/local", "app/staff", "app/trip", "components"];
const LEGACY = /K\.shadow(?:Sm|Md|Lg)\b|var\(--aa-shadow-(?:sm|md|lg)\)/g;

function* sources(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== "node_modules") yield* sources(p);
    } else if (/\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield p;
  }
}

const read = (rel: string) =>
  readFileSync(path.join(WEB, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("AA-1391 agency app elevation", () => {
  it("no page code or shared component uses the legacy shadow tokens", () => {
    const hits: string[] = [];
    for (const root of ROOTS) {
      for (const file of sources(path.join(WEB, root))) {
        const rel = path.relative(WEB, file);
        for (const m of read(rel).matchAll(LEGACY)) hits.push(`${rel}: ${m[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the agency card (Panel) and the pipeline cards lift with elevation level 1", () => {
    expect(read("components/PageTitle.tsx")).toMatch(/boxShadow: K\.elev1/);
    const board = read("components/pipeline/BoardView.tsx");
    for (const testId of ["trip-card", "closed-card"]) {
      const at = board.indexOf(`data-testid="${testId}"`);
      expect(at, testId).toBeGreaterThan(-1);
      expect(board.slice(at, at + 600), testId).toMatch(/boxShadow: K\.elev1/);
    }
    // AA-1331: the column menu is the kit row menu, which brings its own elevation.
    expect(board).toContain("<RowMenu");
  });
});
