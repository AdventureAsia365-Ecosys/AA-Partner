// web/lib/assistant/run.ts
// AA-704 (root ADR 0026) — one question from start to end, on the server: the plan (paid call 1), the look-ups it names
// (lib/assistant/tools.ts), the answer (paid call 2). The browser makes one request and gets the closed turn or the
// API's refusal with its code and Retry-After. Neither the question, the answer nor a look-up is logged.
import type { WebConfig } from "../config";
import { crmCall, type ApiResult } from "../crmApi";
import type { Session } from "../session";
import { studioAccess } from "../studioAccess";
import type { Ask } from "./ask";
import { readAssistantConfig } from "./config";
import { rec, uuid, type Rec } from "./shapes";
import { runLookups, type LookupResult, type PlannedCall } from "./tools";

/** The whole question, under the 60 s edge read timeout (lib/bff.ts), so the browser gets our own answer and not
 *  CloudFront's. */
export const TURN_BUDGET_MS = 50_000; // technical-constant: bound by the edge timeout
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
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const INVALID: TurnResult = { ok: false, status: 502, detail: "invalid_answer" };

/** The planned calls ({tool, args} each), or null when the plan has another shape. */
function plannedCalls(raw: unknown): PlannedCall[] | null {
  if (!Array.isArray(raw)) return null;
  const calls = raw.map(rec).map((c) => (typeof c?.tool === "string" ? { tool: c.tool, args: rec(c.args) ?? {} } : null));
  return calls.every((c) => c !== null) ? calls : null;
}

/** The turn id and the look-ups of an open turn, or null when the plan has another shape. */
function openTurn(turn: Rec): { turnId: string; calls: PlannedCall[] } | null {
  const turnId = uuid(turn.turn_id) as string | undefined;
  const calls = plannedCalls(turn.calls);
  return turn.status === "planned" && turnId !== undefined && calls !== null ? { turnId, calls } : null;
}

/** No answer from the API is 504 (late) or 502 (unreachable), as in the BFF; a refusal keeps its own status. */
function refusalOf(r: Extract<ApiResult<unknown>, { ok: false }>, late: boolean): TurnResult {
  if (r.status !== 0) return r;
  return late ? TIMED_OUT : { ...r, status: 502 };
}

const isBusy = (r: TurnResult) => !r.ok && r.status === 429 && r.detail === "tenant_busy";

/** One question's time and its two writes to the API. */
class Budget {
  private readonly startedAt: number;

  constructor(
    private readonly deps: TurnDeps,
    private readonly now: () => number = deps.now ?? Date.now,
  ) {
    this.startedAt = this.now();
  }

  left(): number {
    return TURN_BUDGET_MS - (this.now() - this.startedAt);
  }

  async post(path: string, body: unknown, mostMs: number = TURN_BUDGET_MS): Promise<TurnResult> {
    const { cfg, session, fetchImpl } = this.deps;
    const timeoutMs = Math.max(1, Math.floor(Math.min(mostMs, this.left())));
    const from = this.now();
    const r = await crmCall<unknown>(cfg, session, "POST", path, { body, fetchImpl, timeoutMs });
    if (!r.ok) return refusalOf(r, this.now() - from >= timeoutMs);
    const turn = rec(r.data);
    return turn ? { ok: true, turn } : INVALID;
  }

  /** The answer step. tenant_busy stored nothing (the API takes its slot before any check): sent once more in time. */
  async answer(turnId: string, body: unknown): Promise<TurnResult> {
    const send = async (): Promise<TurnResult> => {
      if (this.left() < ANSWER_FLOOR_MS) return TIMED_OUT;
      const r = await this.post(`assistant/turns/${turnId}/answer`, body);
      return r.ok && r.turn.status !== "closed" ? INVALID : r;
    };
    const first = await send();
    if (first.ok || !isBusy(first)) return first;
    const waitMs = (first.retryAfter ?? 1) * 1000;
    if (this.left() - waitMs < ANSWER_FLOOR_MS) return first;
    await (this.deps.sleep ?? pause)(waitMs);
    return send();
  }
}

export async function runTurn(ask: Ask, deps: TurnDeps): Promise<TurnResult> {
  const { cfg, session, fetchImpl = fetch } = deps;
  const budget = new Budget(deps);
  const [config, access] = await Promise.all([
    readAssistantConfig(cfg, session, fetchImpl),
    studioAccess(cfg.cisApiUrl, session, fetchImpl),
  ]);
  if (!config.ok) return refusalOf(config, false);
  if (!config.data.enabled) return { ok: false, status: 403, detail: "assistant_disabled" };
  const studio = access === "yes";

  const planned = await budget.post("assistant/turns", { ...ask, studio }, PLAN_BUDGET_MS);
  if (!planned.ok || planned.turn.status === "closed") return planned;
  const open = openTurn(planned.turn);
  if (!open) return INVALID;
  const results = await runLookups(open.calls, {
    cfg,
    session,
    tripId: ask.page.trip_id,
    pieceId: ask.page.piece_id,
    studio,
    timeoutMs: Math.max(1, Math.min(config.data.toolTimeoutMs, budget.left())),
    fetchImpl,
  });
  return withUnavailable(await budget.answer(open.turnId, { results, studio }), results);
}

/** The API does not repeat which look-ups could not be read, so their names go on the turn here (`unavailable`, only when
 *  there are any): the panel says what the answer lacks. */
function withUnavailable(result: TurnResult, results: readonly LookupResult[]): TurnResult {
  const unavailable = results.filter((r) => r.status === "unavailable").map((r) => r.tool);
  return result.ok && unavailable.length > 0 ? { ok: true, turn: { ...result.turn, unavailable } } : result;
}
