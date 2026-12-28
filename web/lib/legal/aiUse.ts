// web/lib/legal/aiUse.ts
// AA-1346: the AI features the legal pages show, from the root AI Use Register (./aiUse.generated.json, written by
// api/scripts/gen_legal_annex.py; the CI job "Vendored CIS copies" fails when it is stale). No React here.
import type { Lang } from "@/app/_kit/core/i18n";
import type { LegalAiFact } from "@/app/_kit/core/LegalDocument";
import generated from "./aiUse.generated.json";
import { AI_USE_VI } from "./aiUse.messages";

export type AiSurface = keyof typeof generated.surfaces;

/** The AI features of these parts of the app, in the register's order. A sentence without a translation stays English. */
export function aiUse(surfaces: readonly AiSurface[], lang: Lang): LegalAiFact[] {
  const say = (text: string): string => (lang === "vi" ? AI_USE_VI[text] ?? text : text);
  return surfaces.flatMap((s) => generated.surfaces[s]).map((f) => ({
    key: f.key,
    title: say(f.title),
    purpose: say(f.purpose),
    providers: f.providers.map(say),
    data: say(f.data),
    check: say(f.check),
  }));
}
