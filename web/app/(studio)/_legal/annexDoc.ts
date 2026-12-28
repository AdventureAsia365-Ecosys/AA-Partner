// web/app/(studio)/_legal/annexDoc.ts
// AA-970 (design v3 card CRM-37b) — the documents of the public pages /legal/data and /legal/subprocessors: the frame
// (annex.messages.ts) around one section of the root DPA Annex 3 public summary (lib/legal/annexMarkdown.ts: the first
// heading is the data page, the second the sub-processor page). No React here.
// AA-1346: on the data page each list item that opens with a bold lead-in ("Where it is kept.") is a section with that
// heading, and "In brief" is the first sentence of some of them. The words are the annex's own.
import { translator, type Lang } from "@/app/_kit/core/i18n";
import { anchor, annexPages, annexSummary, type AnnexSummary } from "@/lib/legal/annexMarkdown";
import { DATA_PATH, SUBPROCESSORS_PATH } from "@/lib/studio/legal";
import { ANNEX_MESSAGES } from "./annex.messages";
import { docText, type BriefLine, type Inline, type LegalDoc, type LegalSectionDoc, type ListItem } from "./legalDoc";

export type AnnexPage = "data" | "subprocessors";

/** The topics of the data page that "In brief" shows, by their lead-in in the annex. */
export const DATA_BRIEF = ["Where it is kept", "Encryption", "AI in the CRM", "Changes"] as const;

/** A list item with a bold lead-in as a section of its own; null for any other item. */
function leadInSection(item: ListItem): LegalSectionDoc | null {
  if (!Array.isArray(item)) return null;
  const [lead, ...rest] = item;
  if (typeof lead === "string" || !("b" in lead) || !rest.length) return null;
  const title = lead.b.replace(/\.$/, "");
  const [first, ...more] = rest;
  return { id: anchor(title), title, blocks: [{ p: [typeof first === "string" ? first.trimStart() : first, ...more] }] };
}

/** The section with its lead-in items as sections after it; everything else stays where it is. */
export function splitLeadIns(section: LegalSectionDoc): LegalSectionDoc[] {
  const intro: LegalSectionDoc = { id: section.id, title: "", blocks: [] };
  const topics: LegalSectionDoc[] = [];
  for (const block of section.blocks) {
    const split = "ul" in block ? block.ul.map(leadInSection) : [];
    if (split.length && split.every((s) => s !== null)) topics.push(...split);
    else intro.blocks.push(block);
  }
  return [intro, ...topics];
}

function firstSentence(text: string): string {
  return /^.*?[.](?=\s+[A-Z]|$)/.exec(text)?.[0] ?? text;
}

function dataBrief(sections: LegalSectionDoc[]): BriefLine[] {
  return DATA_BRIEF.flatMap((title) => {
    const s = sections.find((x) => x.title === title);
    if (!s) return [];
    const body = docText({ sections: [{ ...s, title: "" }] });
    return [{ section: s.id, label: title, text: firstSentence(body) }];
  });
}

export function annexDoc(page: AnnexPage, lang: Lang, summary: AnnexSummary = annexSummary()): LegalDoc {
  const t = translator(ANNEX_MESSAGES, lang);
  const section = annexPages(summary)[page];
  const other: Inline =
    page === "data" ? { a: t("subTitle"), href: SUBPROCESSORS_PATH } : { a: t("dataTitle"), href: DATA_PATH };
  const intro: Inline[] = [page === "data" ? t("dataIntro") : t("subIntro"), " ", t("seeAlso"), " ", other, "."];
  if (t("englishOnly")) intro.push(" ", t("englishOnly"));
  // The section's heading is the page title already: its own blocks go under an untitled section.
  const sections = !section ? [] : page === "data" ? splitLeadIns(section) : [{ ...section, title: "" }];
  return {
    metaTitle: page === "data" ? t("dataMeta") : t("subMeta"),
    title: page === "data" ? t("dataTitle") : t("subTitle"),
    version: t("version", summary.version),
    updated: t("updated", summary.updated),
    inBrief: page === "data" ? dataBrief(sections) : [],
    intro,
    sections,
  };
}

/** The version line of both pages: the annex's version and review date. */
export function annexMeta(doc: LegalDoc, lang: Lang): string {
  return `${translator(ANNEX_MESSAGES, lang)("versionLabel")} · ${doc.version} · ${doc.updated}`;
}
