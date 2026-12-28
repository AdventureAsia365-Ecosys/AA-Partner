// web/lib/assistant/turn.ts
// AA-704 — a closed turn as the panel shows it, rebuilt from named fields. The text stays plain text. Only `links` become
// links, and only to a page of this app: the pattern leaves out "//host", a backslash, a scheme and control characters,
// and the path must be one of the CRM or the Content studio.
import { areaOfPath } from "@/lib/landing";
import { code, list, rec, type Rec } from "./shapes";

export const REFUSAL_CODES = [
  "out_of_scope", "high_risk_advice", "other_agency", "internal_data", "write_not_supported", "prompt_request",
] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

export interface TurnLink {
  key: string;
  href: string;
}

/** What the answer used: a help topic (with its place on the Help page when it has one) or a look-up. */
export type TurnSource = { kind: "help"; title: string; href: string | null } | { kind: "lookup"; tool: string };

export interface AiMark {
  generator?: string;
  generatedAt?: string;
}

export type ShownTurn =
  | { outcome: "answered"; text: string; ai: AiMark; sources: TurnSource[]; links: TurnLink[]; unavailable: string[] }
  | { outcome: "refused"; refusal: RefusalCode; links: TurnLink[] }
  | { outcome: "no_answer"; links: TurnLink[]; unavailable: string[] }
  /** The turn ended without an answer; `code` is never shown, it only picks the words. */
  | { outcome: "error"; code: string | null };

const APP_PATH = /^\/[A-Za-z0-9][\w\-/]*(?:\?[\w\-=&]*)?$/;
const HELP_TOPIC = /^web\/(help|whats-new)\.(?:en|vi)#([a-z0-9-]+)(?:~\d+)?$/;

/** An address of a page of this app, or null. */
export function appHref(value: unknown): string | null {
  if (typeof value !== "string" || !APP_PATH.test(value)) return null;
  return areaOfPath(value.split("?")[0]) ? value : null;
}

/** The place of a help passage on the Help page (app/(crm)/help/page.tsx ids); null for a passage of the guides, which
 *  the app has no page for. */
export function helpHref(id: unknown): string | null {
  const m = typeof id === "string" ? HELP_TOPIC.exec(id) : null;
  if (!m) return null;
  const [, book, topic] = m;
  if (book === "whats-new") return `/help#new-${topic}`;
  return topic === "data" ? "/help#data" : `/help#using-${topic}`;
}

function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  return [...new Map(items.map((item) => [keyOf(item), item])).values()];
}

const recs = (value: unknown): Rec[] => (list(value) ?? []).map(rec).filter((r): r is Rec => r !== null);

function links(value: unknown): TurnLink[] {
  const found = recs(value).flatMap((r) => {
    const href = appHref(r.href);
    return href && typeof r.key === "string" ? [{ key: r.key, href }] : [];
  });
  return uniqueBy(found, (l) => l.href);
}

function sources(value: unknown): TurnSource[] {
  const found = recs(value).flatMap((r): TurnSource[] => {
    if (r.kind === "lookup" && typeof r.id === "string") return [{ kind: "lookup", tool: r.id }];
    if (r.kind === "help" && typeof r.title === "string" && r.title) return [{ kind: "help", title: r.title, href: helpHref(r.id) }];
    return [];
  });
  return uniqueBy(found, (s) => (s.kind === "help" ? `help:${s.title}` : `lookup:${s.tool}`));
}

function aiMark(value: unknown): AiMark {
  const raw = rec(value);
  const word = (v: unknown) => (typeof v === "string" ? v : undefined);
  return { generator: word(raw?.generator), generatedAt: word(raw?.generated_at) };
}

const isRefusal = (v: unknown): v is RefusalCode => (REFUSAL_CODES as readonly unknown[]).includes(v);

/** The turn to show. Another shape, or a refusal the panel has no words for, is an error. */
export function shownTurn(value: unknown): ShownTurn {
  const raw = rec(value) ?? {};
  const unavailable = [...new Set((list(raw.unavailable) ?? []).filter((t): t is string => typeof t === "string"))];
  if (raw.outcome === "answered" && typeof raw.text === "string" && raw.text.trim()) {
    return { outcome: "answered", text: raw.text, ai: aiMark(raw.ai), sources: sources(raw.sources), links: links(raw.links), unavailable };
  }
  if (raw.outcome === "refused" && isRefusal(raw.refusal_code)) {
    return { outcome: "refused", refusal: raw.refusal_code, links: links(raw.links) };
  }
  if (raw.outcome === "no_answer") return { outcome: "no_answer", links: links(raw.links), unavailable };
  return { outcome: "error", code: (code(raw.error_code) as string | undefined) ?? null };
}
