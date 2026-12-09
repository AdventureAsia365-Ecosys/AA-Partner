// AA-1201 (S306) — the kit scale rules are on in the agency app, and CI can tell which rules a change switches on
// (scripts/kit-new-rules.mjs), so their existing uses are frozen once and then only shrink.
import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs CLI module without type declarations
import { newRules } from "../scripts/kit-new-rules.mjs";

const WEB = path.resolve(__dirname, "..");
const SCALE = ["aa-kit/no-raw-font-size", "aa-kit/no-raw-spacing"];
type Cfg = { rules: Record<string, unknown[]> };

describe("AA-1201 kit scale rules", () => {
  it("are errors on CRM and studio page code and the shared components, not on the kit core", async () => {
    const eslint = new ESLint({ cwd: WEB });
    for (const file of ["app/(crm)/example/page.tsx", "app/(studio)/portal/example/page.tsx", "components/Example.tsx"]) {
      const cfg = await eslint.calculateConfigForFile(path.join(WEB, file));
      for (const rule of SCALE) expect(cfg.rules[rule], `${rule} on ${file}`).toEqual([2]);
    }
    const core = await eslint.calculateConfigForFile(path.join(WEB, "app/_kit/core/Section.tsx"));
    for (const rule of SCALE) expect(core.rules?.[rule], `${rule} on the kit core`).toBeUndefined();
  }, 60_000);

  it("refuse a raw font size and spacing in new page code, accept the kit tokens", async () => {
    const eslint = new ESLint({ cwd: WEB });
    const filePath = path.join(WEB, "app/(crm)/s306-proof/page.tsx");
    const [bad] = await eslint.lintText(
      `export default function Page() {\n  return <p style={{ fontSize: 13, padding: "10px 14px" }}>x</p>;\n}\n`,
      { filePath },
    );
    expect(bad.messages.filter((m) => SCALE.includes(m.ruleId ?? "")).map((m) => m.ruleId).sort()).toEqual(SCALE);
    const [good] = await eslint.lintText(
      `import { SPACE, TYPE } from "@/app/_kit";\nexport default function Page() {\n  return <p style={{ fontSize: TYPE.body, padding: SPACE.sm }}>x</p>;\n}\n`,
      { filePath },
    );
    expect(good.messages.filter((m) => SCALE.includes(m.ruleId ?? ""))).toEqual([]);
  }, 60_000);

  it("kit-new-rules: a rule is new only when on at the head and off at the base for every file listing it", async () => {
    const supp = { "app/a.tsx": { N: { count: 2 }, R: { count: 1 } }, "app/b.tsx": { N: { count: 1 }, M: { count: 1 } } };
    const head = async (): Promise<Cfg> => ({ rules: { N: [2], R: [2], M: [2] } });
    const base = async (f: string): Promise<Cfg> => ({ rules: { R: [2], ...(f === "app/b.tsx" ? { M: [0] } : { M: [2] }) } });
    expect(await newRules(supp, head, base)).toEqual(["M", "N"]);
    const baseOnForA = async (f: string): Promise<Cfg> => ({ rules: f === "app/a.tsx" ? { N: [2], R: [2] } : {} });
    // AA-1228: N ran at the base for a.tsx only, so it is new for b.tsx alone (rule@file), not as a whole.
    expect(await newRules(supp, head, baseOnForA)).toEqual(["M", "N@app/b.tsx"]);
    expect(await newRules(supp, async () => ({ rules: { N: [0] } }), async () => ({ rules: {} }))).toEqual([]);
  });
});
