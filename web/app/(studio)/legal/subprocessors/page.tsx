// web/app/(studio)/legal/subprocessors/page.tsx
// AA-970 (design v3 card CRM-37b) — /legal/subprocessors, the public sub-processor list: rendered from the root DPA
// Annex 3 public summary (its second section, a table, one card per sub-processor below 1024 px; lib/legal/annexMarkdown.ts), in the frame of
// the studio's draft legal pages. Public (lib/hosts.ts), not indexed while the annex is a draft.
import type { Metadata } from "next";
import LegalPage from "@/app/(studio)/_legal/LegalPage";
import { annexDoc, annexMeta } from "@/app/(studio)/_legal/annexDoc";
import { serverContext } from "@/lib/serverContext";

export async function generateMetadata(): Promise<Metadata> {
  const { lang } = await serverContext();
  return { title: annexDoc("subprocessors", lang).metaTitle, robots: { index: false, follow: true } };
}

export default async function SubprocessorsPage() {
  const { lang } = await serverContext();
  const doc = annexDoc("subprocessors", lang);
  return <LegalPage doc={doc} lang={lang} meta={annexMeta(doc, lang)} wide />;
}
