// web/lib/assistant/run.ts
// AA-704 (root ADR 0026) — one question from start to end, on the server: the plan (paid call 1), the look-ups it names
// (lib/assistant/tools.ts), the answer (paid call 2). The browser makes one request and gets the closed turn or the
// API's refusal with its code and Retry-After. Neither the question, the answer nor a look-up is logged.
import type { WebConfig } from "../config";
import { crmCall } from "../crmApi";
import type { Session } from "../session";
import { studioAccess } from "../studioAccess";
import type { Ask } from "./ask";
import { readAssistantConfig } from "./config";
import { rec, uuid, type Rec } from "./shapes";
import { runLookups, type PlannedCall } from "./tools";

/** technical-constant: the whole question, under the 60 s edge read timeout (lib/bff.ts), so the browser gets our own
 *  answer and not CloudFront's. */
export const TURN_BUDGET_MS = 50_000;
/** technical-constant: the plan's share of it. */
export const PLAN_BUDGET_MS = 25_000;
/** technical-constant: with less than this left no answer is asked for: it would be paid for and then cut off. */
export const ANSWER_FLOOR_MS = 3_000;

export type TurnResult =
  | { ok: true; turn: Rec }
  | { ok: false; status: number; detail: string; retryAfter?: number };

export interface TurnDeps {
  cfg: WebConfig;
  session: Session;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const TIMED_OUT: TurnResult = { ok: false, status: 504, detail: "api_timeout" };
const INVALID: TurnResult = { ok: false, status: 502, detail: "invalid_answer" };

/** The planned calls ({tool, args} each), or null when the plan has another shape. */
function plannedCalls(raw: unknown): PlannedCall[] | null {
  if (!Array.isArray(raw)) return null;
  const calls = raw.map(rec).map((c) => (typeof c?.tool === "string" ? { tool: c.tool, args: rec(c.args) ?? {} } : null));
  return calls.every((c) => c !== null) ? calls : null;
}

export async function runTurn(ask: Ask, deps: TurnDeps): Promise<TurnResult> {
  const { cfg, session, fetchImpl = fetch, now = Date.now } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const startedAt = now();
  const left = () => TURN_BUDGET_MS - (now() - startedAt);

  /** One of the two writes; no answer from the API becomes 504 (late) or 502 (unreachable), as in the BFF. */
  const post = async (path: string, body: unknown, budgetMs: number): Promise<TurnResult> => {
    const timeoutMs = Math.max(1, Math.floor(Math.min(budgetMs, left())));
    const from = now();
    const r = await crmCall<unknown>(cfg, session, "POST", path, { body, fetchImpl, timeoutMs });
    if (r.ok) {
      const turn = rec(r.data);
      return turn ? { ok: true, turn } : INVALID;
    }
    if (r.status === 0) return now() - from >= timeoutMs ? TIMED_OUT : { ...r, status: 502 };
    return r;
  };

  const [config, access] = await Promise.all([
    readAssistantConfig(cfg, session, fetchImpl),
    studioAccess(cfg.cisApiUrl, session, fetchImpl),
  ]);
  if (!config.ok) return config.status === 0 ? { ...config, status: 502 } : config;
  if (!config.data.enabled) return { ok: false, status: 403, detail: "assistant_disabled" };
  const studio = access === "yes";

  const planned = await post("assistant/turns", { ...ask, studio }, PLAN_BUDGET_MS);
  if (!planned.ok || planned.turn.status === "closed") return planned;
  const turnId = uuid(planned.turn.turn_id);
  const calls = plannedCalls(planned.turn.calls);
  if (planned.turn.status !== "planned" || turnId === undefined || calls === null) return INVALID;

  const results = await runLookups(calls, {
    cfg,
    session,
    tripId: ask.page.trip_id,
    pieceId: ask.page.piece_id,
    studio,
    timeoutMs: Math.max(1, Math.min(config.data.toolTimeoutMs, left())),
    fetchImpl,
  });

  const answer = async (): Promise<TurnResult> => {
    if (left() < ANSWER_FLOOR_MS) return TIMED_OUT;
    const r = await post(`assistant/turns/${turnId}/answer`, { results, studio }, left());
    return r.ok && r.turn.status !== "closed" ? INVALID : r;
  };
  const first = await answer();
  // tenant_busy stored nothing (the API takes its slot before any check): the same results may be sent once more.
  if (first.ok || first.status !== 429 || first.detail !== "tenant_busy") return first;
  const waitMs = (first.retryAfter ?? 1) * 1000;
  if (left() - waitMs < ANSWER_FLOOR_MS) return first;
  await sleep(waitMs);
  return answer();
}
