// web/lib/assistant/ask.ts
// AA-704 — what the panel posts to /api/assistant, checked and rebuilt from named fields: anything else in the body (a
// `studio` flag, look-up results) is dropped here and never reaches the API.
import { rec, uuid } from "./shapes";

export interface Ask {
  question: string;
  lang: "en" | "vi";
  page: { area: "crm" | "studio"; key: string; trip_id: string | null; piece_id: string | null };
}

export const ASK_BODY_BYTES = 64_000; // technical-constant: = the API's BODY_BOUND (api/app/routers/assistant.py)
const PAGE_KEY = /^[a-z][a-z0-9-]{0,40}$/; // = the API's PAGE_PATTERN

/** null = no id sent; undefined = not an id. */
function idOf(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === "string" ? (uuid(v.toLowerCase()) as string | undefined) : undefined;
}

/** The page the question was asked on, or null when the value is not one. */
function pageOf(v: unknown): Ask["page"] | null {
  const page = rec(v);
  if (!page || (page.area !== "crm" && page.area !== "studio")) return null;
  const key = page.key === undefined ? "other" : page.key;
  const tripId = idOf(page.trip_id);
  const pieceId = idOf(page.piece_id);
  if (typeof key !== "string" || !PAGE_KEY.test(key) || tripId === undefined || pieceId === undefined) return null;
  return { area: page.area, key, trip_id: tripId, piece_id: pieceId };
}

/** The question and the page, or null when the body is not one. The length limit is the API's (question_too_long). */
export function parseAsk(body: unknown): Ask | null {
  const raw = rec(body);
  if (!raw || typeof raw.question !== "string") return null;
  // Composed characters, as the panel counts them: a decomposed "ế" would count as three at the API.
  const question = raw.question.normalize("NFC").trim();
  const { lang } = raw;
  const page = pageOf(raw.page);
  if (!question || !page || (lang !== "en" && lang !== "vi")) return null;
  return { question, lang, page };
}
