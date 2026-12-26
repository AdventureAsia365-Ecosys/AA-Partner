// web/app/(studio)/_legal/LegalPage.tsx
// AA-886 — shell of the agency app's public legal pages, with a draft banner that is ALWAYS shown while counsel has not
// approved the text.
// AA-1036 (R3): the page renders a structured document (legalDoc.ts) in the UI language (the app's one setting, read
// per request); the frame's words are legal.messages.ts. The Vietnamese document is a translation for reading and says
// so; the English one applies.
// AA-970: the public data and sub-processor pages (rendered from the root DPA Annex 3) use this frame too, with the
// annex's own version line.
// AA-1346: the layout is the kit LegalDocument (contents, "In brief", 720 px column; light and dark). The section "ai"
// opens with the AI features from the AI Use Register (lib/legal/aiUse.ts); a document without that section gets one.
import Link from "next/link";
import type { ReactNode } from "react";
import { LOGO_SRC, SUPPORT_EMAIL } from "@/app/_kit/core/brand";
import { Callout } from "@/app/_kit/core/Callout";
import { translator, type Lang } from "@/app/_kit/core/i18n";
import { LegalAiFacts, LegalDocument, LegalSection } from "@/app/_kit/core/LegalDocument";
import { PageFrame } from "@/app/_kit/core/PageFrame";
import { K, SPACE, TYPE, sans } from "@/app/_kit/core/tokens";
import { aiUse, type AiSurface } from "@/lib/legal/aiUse";
import { DATA_PATH, PRIVACY_PATH, SUBPROCESSORS_PATH, TERMS_PATH } from "@/lib/studio/legal";
import type { Block, Inline, LegalDoc, ListItem } from "./legalDoc";
import { LEGAL_MESSAGES } from "./legal.messages";
import { RowsTable } from "./RowsTable";

/** A link in the body text; external links open in a new tab. */
export function A({ href, children }: { href: string; children: ReactNode }) {
  const external = href.startsWith("http");
  return <a href={href} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{children}</a>;
}

export function Runs({ runs }: { runs: Inline[] }) {
  return (
    <>
      {runs.map((r, i) =>
        typeof r === "string" ? <span key={i}>{r}</span>
          : "b" in r ? <strong key={i}>{r.b}</strong>
            : <A key={i} href={r.href}>{r.a}</A>)}
    </>
  );
}

function Item({ item }: { item: ListItem }) {
  if (Array.isArray(item)) return <li><Runs runs={item} /></li>;
  return (
    <li>
      <Runs runs={item.text} />
      <ul>{item.ul.map((x, i) => <Item key={i} item={x} />)}</ul>
    </li>
  );
}

function BlockView({ block, lang }: { block: Block; lang: Lang }) {
  if ("p" in block) return <p><Runs runs={block.p} /></p>;
  if ("rows" in block) return <RowsTable rows={block.rows} lang={lang} />;
  return <ul>{block.ul.map((x, i) => <Item key={i} item={x} />)}</ul>;
}

function DraftBanner({ lang }: { lang: Lang }) {
  const t = translator(LEGAL_MESSAGES, lang);
  return (
    <Callout tone="accent" testId="legal-draft-banner" title={t("draftLabel")}>
      {t("draftBody")} <A href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</A>.
      {t("translationNote") && <span data-testid="legal-translation-note"> {t("translationNote")}</span>}
    </Callout>
  );
}

export default function LegalPage({
  doc,
  lang,
  meta,
  ai = [],
  wide,
}: {
  doc: LegalDoc;
  lang: Lang;
  /** AA-970: the version line of a page rendered from another document (the annex); default the document's own. */
  meta?: string;
  /** The parts of the app whose AI features the section "ai" shows. */
  ai?: readonly AiSurface[];
  /** The page is mostly a table. */
  wide?: boolean;
}) {
  const t = translator(LEGAL_MESSAGES, lang);
  const facts = ai.length ? <LegalAiFacts facts={aiUse(ai, lang)} lang={lang} /> : null;
  const link = { color: K.muted };
  return (
    // The page frame is the kit PageFrame (the one <main>, AA-1008 S6f). overflowY visible: the document scrolls, so the
    // contents rail can stay in view.
    <PageFrame style={{ minHeight: "100vh", background: K.bg, fontFamily: sans, padding: `${SPACE["2xl"]} ${SPACE.lg}`, boxSizing: "border-box", overflowY: "visible" }}>
      <div lang={lang} style={{ maxWidth: 1080, margin: "0 auto" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={LOGO_SRC} alt={t("logoAlt")} width={52} height={33} style={{ width: 52, height: "auto", display: "block", marginBottom: SPACE.xl }} />
        <LegalDocument
          lang={lang}
          title={doc.title}
          status={t("draftStatus")}
          meta={meta ?? t("versionLine", doc.version, doc.updated)}
          notice={<DraftBanner lang={lang} />}
          intro={<p><Runs runs={doc.intro} /></p>}
          inBrief={doc.inBrief}
          wide={wide}
          footer={
            <nav aria-label={t("nav")} style={{ display: "flex", flexWrap: "wrap", gap: SPACE.lg, fontSize: TYPE.small, marginTop: SPACE["2xl"], paddingTop: SPACE.lg, borderTop: `1px solid ${K.line}` }}>
              <a href={PRIVACY_PATH} style={link}>{t("privacy")}</a>
              <a href={TERMS_PATH} style={link}>{t("terms")}</a>
              <a href={DATA_PATH} style={link}>{t("data")}</a>
              <a href={SUBPROCESSORS_PATH} style={link}>{t("subprocessors")}</a>
              {/* S282: no prefetch. /portal/dashboard redirects a signed-out visitor to the sign-in host; a prefetch of it on
                  a short page (footer in view) made the browser resolve that host on page load (Visual, legal-data 1440). */}
              <Link href="/portal/dashboard" prefetch={false} style={link}>{t("login")}</Link>
            </nav>
          }
        >
          {doc.sections.map((s) => (
            <LegalSection key={s.id} id={s.id} title={s.title || undefined}>
              {s.id === "ai" && facts}
              {s.blocks.map((b, i) => <BlockView key={i} block={b} lang={lang} />)}
            </LegalSection>
          ))}
          {facts && !doc.sections.some((s) => s.id === "ai") && (
            <LegalSection id="ai" title={t("aiFeatures")}>{facts}</LegalSection>
          )}
        </LegalDocument>
      </div>
    </PageFrame>
  );
}
