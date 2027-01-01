// web/lib/assistant/client.ts
// AA-704 — the panel's two calls of /api/assistant (app/api/assistant/route.ts), from the browser. A 401
// `session_expired` renews the session in the background once and sends again, like bffFetch, but never leaves the page:
// the member's text must stay. Only that code: the route says it before anything is asked, so the question is never paid
// for twice.
import { renewSession } from "@/lib/bffClient";
import { serverRetryAfter } from "@/lib/retryAfter";
import type { AskPage, AssistantArea } from "./page";
import { count, rec } from "./shapes";
import { shownTurn, type ShownTurn } from "./turn";

export interface AssistantSetup {
  agency: string;
  aiEnabled: boolean;
  maxQuestionChars: number;
  turnsLeftToday: number;
  /** Days a question and its answer are kept (a setting). */
  retentionDays: number;
}

export type AskProblem =
  | "busy" | "dayCap" | "monthCap" | "aiBudget" | "aiToday" | "tooLong" | "error" | "agencyChanged" | "signedOut" | "aiOff"
  | "assistantOff";

export type AskOutcome =
  | { ok: true; turn: Exclude<ShownTurn, { outcome: "error" }> }
  | { ok: false; problem: AskProblem; retryAfter?: number };

const PATH = "/api/assistant";

/** The question's length as the API counts it: composed characters, trimmed, by code points. */
export function questionLength(text: string): number {
  return [...text.normalize("NFC").trim()].length;
}

/** The route's answer as the panel uses it, or null: not shown, or a value is missing. */
function setupOf(raw: Record<string, unknown> | null): AssistantSetup | null {
  if (raw?.show !== true || typeof raw.agency !== "string") return null;
  const maxQuestionChars = count(raw.max_question_chars);
  const turnsLeftToday = count(raw.turns_left_today);
  const retentionDays = count(raw.retention_days);
  if (!maxQuestionChars || turnsLeftToday === undefined || !retentionDays) return null;
  return { agency: raw.agency, aiEnabled: raw.ai_enabled === true, maxQuestionChars, turnsLeftToday, retentionDays };
}

/** What the button needs, or null: the assistant is not shown (off, no CRM role, an error, another shape). */
export async function readSetup(area: AssistantArea): Promise<AssistantSetup | null> {
  try {
    const res = await fetch(`${PATH}?area=${area}`, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
    return res.ok ? setupOf(rec(await res.json())) : null;
  } catch {
    return null;
  }
}

/** The words for a refusal of the route or of the API, by its code. Unlisted = "error". */
const BY_DETAIL: Readonly<Record<string, AskProblem>> = {
  tenant_busy: "busy",
  assistant_day_cap: "dayCap",
  assistant_month_cap: "monthCap",
  question_too_long: "tooLong",
  body_too_large: "tooLong",
  agency_changed: "agencyChanged",
  ai_disabled: "aiOff",
  assistant_disabled: "assistantOff",
};

/** The same for a turn that ended without an answer (the model gateway's codes, api/app/llm/gateway.py). */
const BY_ERROR_CODE: Readonly<Record<string, AskProblem>> = {
  rate_limited: "busy",
  ai_disabled: "aiOff",
  budget_exhausted: "aiBudget",
  // The CRM as a whole: its daily AI budget is used up, or its AI is off. Asking again today cannot help.
  app_budget_exhausted: "aiToday",
  app_disabled: "aiToday",
};

const pick = (from: Readonly<Record<string, AskProblem>>, key: unknown): AskProblem =>
  typeof key === "string" && Object.hasOwn(from, key) ? from[key] : "error";

interface Answer {
  res: Response;
  body: unknown;
}

const detailOf = (a: Answer) => rec(a.body)?.detail;

function outcomeOf(a: Answer): AskOutcome {
  if (a.res.status === 401) return { ok: false, problem: "signedOut" };
  if (!a.res.ok) {
    return { ok: false, problem: pick(BY_DETAIL, detailOf(a)), retryAfter: serverRetryAfter(a.res) ?? undefined };
  }
  const turn = shownTurn(a.body);
  return turn.outcome === "error" ? { ok: false, problem: pick(BY_ERROR_CODE, turn.code) } : { ok: true, turn };
}

/** Ask one question. Never throws. */
export async function askAssistant(q: { question: string; lang: "en" | "vi"; page: AskPage; agency: string }): Promise<AskOutcome> {
  const send = async (): Promise<Answer> => {
    const res = await fetch(PATH, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(q),
    });
    return { res, body: await res.json().catch(() => null) };
  };
  try {
    const first = await send();
    if (first.res.status !== 401 || detailOf(first) !== "session_expired") return outcomeOf(first);
    await renewSession();
    return outcomeOf(await send());
  } catch {
    return { ok: false, problem: "error" };
  }
}
