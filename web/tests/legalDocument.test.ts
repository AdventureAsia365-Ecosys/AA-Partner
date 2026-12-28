// AA-1346: the legal pages use the kit LegalDocument. "In brief" only repeats the page's own sentences; the section "ai"
// opens with the AI features of the root AI Use Register (lib/legal/aiUse.generated.json), in English and Vietnamese;
// every page keeps its draft banner and stays out of search engines.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DATA_BRIEF, annexDoc, splitLeadIns } from "@/app/(studio)/_legal/annexDoc";
import { briefNotInText, docText, rowOpen, type LegalDoc } from "@/app/(studio)/_legal/legalDoc";
import { PRIVACY_DOC } from "@/app/(studio)/legal/privacy/privacy.messages";
import { TERMS_DOC } from "@/app/(studio)/legal/partner-terms/terms.messages";
import { AI_TERMS, AI_TERMS_BRIEF, termsEn, termsVi } from "@/lib/i18nTerms";
import generated from "@/lib/legal/aiUse.generated.json";
import { AI_USE_VI } from "@/lib/legal/aiUse.messages";
import { aiUse } from "@/lib/legal/aiUse";

const state: { lang: "en" | "vi" } = { lang: "en" };
vi.mock("@/lib/serverContext", () => ({ serverContext: async () => ({ lang: state.lang }) }));
vi.mock("@/lib/crmContext", () => ({ crmContext: async () => ({ apiDown: false, lang: state.lang }) }));

const terms = await import("@/app/(studio)/legal/partner-terms/page");
const privacy = await import("@/app/(studio)/legal/privacy/page");
const data = await import("@/app/(studio)/legal/data/page");
const subprocessors = await import("@/app/(studio)/legal/subprocessors/page");
const crmTerms = await import("@/app/(crm)/legal/terms/page");

const LANGS = ["en", "vi"] as const;
const FACTS = Object.values(generated.surfaces).flat();
const escape = (s: string) => renderToStaticMarkup(createElement("i", null, s)).slice(3, -4);

/** The markup of the section "ai", up to the next section. */
function aiSection(html: string): string {
  const at = html.indexOf('<section id="ai"');
  expect(at).toBeGreaterThan(-1);
  return html.slice(at).split("<section id=", 2).join("").split("</section>")[0];
}

describe("the AI features from the register", () => {
  it("have a Vietnamese text for every English one, and no translation is left over", () => {
    const texts = new Set(FACTS.flatMap((f) => [f.title, f.purpose, f.data, f.check, ...f.providers]));
    expect([...texts].filter((s) => !AI_USE_VI[s])).toEqual([]);
    expect(Object.keys(AI_USE_VI).filter((s) => !texts.has(s))).toEqual([]);
  });

  it("show no stage name, budget, account label, provider order or issue id", () => {
    const text = [...FACTS.flatMap((f) => [f.title, f.purpose, f.data, f.check, ...f.providers]), ...Object.values(AI_USE_VI)].join("\n");
    expect(text).not.toMatch(/`|\b[a-z]+[0-9]*_[a-z_]+\b|\bUSD\b|\bacc[1-4]\b|\bAA-\d+|→|\d{12}|fallback/i);
  });

  it("name only providers the terms and the privacy notice name too", () => {
    const makers = aiUse(["studio"], "en").flatMap((f) => f.providers).map((p) => p.split(/[ ,]/)[0]).filter((m) => m !== "Jev");
    for (const doc of [TERMS_DOC.en, PRIVACY_DOC.en]) for (const maker of makers) expect(docText(doc, "ai")).toContain(maker);
    expect(docText(PRIVACY_DOC.en, "ai")).toContain("Jev, by TypeSafe");
  });
});

describe("In brief", () => {
  const docs: [string, LegalDoc][] = LANGS.flatMap((l): [string, LegalDoc][] => [
    [`terms ${l}`, TERMS_DOC[l]], [`privacy ${l}`, PRIVACY_DOC[l]], [`data ${l}`, annexDoc("data", l)],
  ]);
  it.each(docs)("%s: every line is a sentence of the section it links to", (_name, doc) => {
    expect(doc.inBrief.length).toBeGreaterThanOrEqual(4);
    expect(briefNotInText(doc)).toEqual([]);
  });

  it("the check itself finds a line the text does not say", () => {
    const doc = { ...TERMS_DOC.en, inBrief: [{ section: "ai", text: "AI is never wrong." }] };
    expect(briefNotInText(doc)).toEqual(["ai: AI is never wrong."]);
  });

  it("the data page has one line per chosen topic of the annex", () => {
    expect(annexDoc("data", "en").inBrief.map((b) => b.label)).toEqual([...DATA_BRIEF]);
  });

  it("the CRM terms repeat their own bullets", () => {
    for (const { key, of } of AI_TERMS_BRIEF) {
      expect(AI_TERMS).toContain(of);
      expect(termsEn[of]).toContain(termsEn[key]);
      expect(termsVi[of]).toContain(termsVi[key]);
    }
  });
});

describe("the pages", () => {
  const PAGES = [
    { name: "terms", mod: terms, surfaces: ["studio"] },
    { name: "privacy", mod: privacy, surfaces: ["studio"] },
    { name: "data", mod: data, surfaces: ["studio", "crm"] },
  ] as const;

  it.each(LANGS)("show the banner, the contents and the AI features first in #ai (%s)", async (lang) => {
    state.lang = lang;
    for (const { name, mod, surfaces } of PAGES) {
      const html = renderToStaticMarkup(await mod.default());
      expect(html, name).toContain('data-testid="legal-draft-banner"');
      expect(html.match(/<h1/g), name).toHaveLength(1);
      expect(html.match(/href="#ai"/g)?.length, name).toBeGreaterThanOrEqual(2);
      const ai = aiSection(html);
      expect(ai, name).toMatch(/__body"><div class="aa-kit-legal__facts"/);
      for (const f of aiUse(surfaces, lang)) expect(ai, `${name} ${f.key}`).toContain(escape(f.purpose));
      expect(await mod.generateMetadata(), name).toMatchObject({ robots: { index: false, follow: true } });
    }
    expect(await subprocessors.generateMetadata()).toMatchObject({ robots: { index: false, follow: true } });
  });

  it.each(LANGS)("the CRM terms show the CRM's features, then every bullet (%s)", async (lang) => {
    state.lang = lang;
    const html = renderToStaticMarkup(await crmTerms.default());
    const ai = aiSection(html);
    for (const f of aiUse(["crm"], lang)) expect(ai).toContain(escape(f.purpose));
    for (const key of AI_TERMS) expect(ai).toContain(escape((lang === "vi" ? termsVi : termsEn)[key]));
    expect(html).toContain(escape((lang === "vi" ? termsVi : termsEn)["terms.subtitle"]));
  });
});

describe("the annex as sections", () => {
  it("turns lead-in items into sections and leaves other lists alone", () => {
    const plain = { ul: [["No lead-in here."]] };
    const out = splitLeadIns({ id: "zz", title: "Zz", blocks: [{ p: ["Hello."] }, { ul: [[{ b: "Where." }, " Nowhere Bay."]] }, plain] });
    expect(out).toEqual([
      { id: "zz", title: "", blocks: [{ p: ["Hello."] }, plain] },
      { id: "where", title: "Where", blocks: [{ p: ["Nowhere Bay."] }] },
    ]);
  });

  it("a row is open while a cell says to be confirmed", () => {
    const row = (where: string) => ({ title: ["Invented Cloud"], fields: [{ label: "Where", value: [where] }] });
    expect(rowOpen(row("To be confirmed"))).toBe(true);
    expect(rowOpen(row("Nowhere Bay"))).toBe(false);
  });
});
