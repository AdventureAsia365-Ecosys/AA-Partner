// web/lib/assistant/mappers.ts
// AA-704 — from the response a page's read gives to what the assistant may be told: one pure function per look-up. Each
// builds a new object from named fields (never a spread of the response), so a name, an e-mail, a phone number, a title
// or a note a response carries has no way out of the web server. The one free text sent is a channel's own last error,
// which CIS writes as a fixed sentence; what Facebook itself said after "returned an error" stays out (channelError).
import {
  code, codes, compact, count, currency, day, dayOrMoment, flag, list, moment, money, number, rec, sum, take, text, uuid,
  type Rec,
} from "./shapes";

const ERROR_TEXT_CHARS = 200; // technical-constant: = api/app/assistant/tools.py ERROR_TEXT_CHARS
const INVOICES = 20; // technical-constant: = the API's trip_invoices shape
const NEXT_TASKS = 5; // technical-constant: = the API's my_tasks shape
const LAST_MOVES = 5; // technical-constant: = the API's trip_status history
const WAITING_ON = ["agency", "client", "aa", "supplier", "none"];

export function whoami(raw: Rec): Rec {
  const held = Object.entries(rec(raw.permissions) ?? {}).filter(([k, v]) => v === true && code(k) !== undefined).map(([k]) => k);
  const lapse = rec(raw.plan_lapse);
  return compact({
    ...take(raw, { member_role: code, crm_entitled: flag, ai_paused: flag, preview: flag }),
    plan_lapse: lapse ? take(lapse, { state: code, lapsed_at: moment, grace_ends_at: moment }) : undefined,
    permissions: held.length ? held : undefined, // an empty list would read as "no permissions"
  });
}

export function aiUsage(raw: Rec): Rec {
  return take(raw, {
    ai_enabled: flag,
    ai_budget_usd: money,
    budget_max_usd: money,
    spent_usd_month: money,
    budget_used_pct: number,
    alert_level: count,
    ai_assist_allowed: flag,
    test_mode: flag,
  });
}

/** The trips with an issue. Cards are capped per stage, so with one stage cut short the numbers would be too low. */
function issueCounts(stages: readonly (Rec | null)[]): Rec | undefined {
  const cards: Rec[] = [];
  for (const s of stages) {
    const shown = list(s?.cards);
    if (!s || s.truncated !== false || !shown) return undefined;
    for (const c of shown) cards.push(rec(c) ?? {});
  }
  return {
    passport: cards.filter((c) => (count(c.passport_issues) ?? 0) > 0).length,
    aa_cancelled: cards.filter((c) => c.aa_cancelled === true).length,
    aa_tour_retired: cards.filter((c) => c.aa_tour_retired === true).length,
  };
}

/** Trips per stage, the open ones and the closed ones. */
function byStage(stages: readonly (Rec | null)[], closed: Rec): Rec | undefined {
  const named: [unknown, unknown][] = [...stages.map((s): [unknown, unknown] => [s?.stage, s?.count]), ...Object.entries(closed)];
  const kept = compact(Object.fromEntries(named.filter(([stage]) => code(stage) !== undefined).map(([stage, n]) => [stage, count(n)])));
  return Object.keys(kept).length ? kept : undefined;
}

export function pipelineOverview(raw: Rec): Rec {
  const stages = (list(raw.stages) ?? []).map(rec);
  const waiting = rec(raw.waiting_on_counts);
  return compact({
    owner: code(rec(raw.filter)?.owner),
    // The response's own total does not follow the waiting_on filter; the open stages' counts do.
    total: sum(stages.map((s) => s?.count)),
    by_stage: byStage(stages, rec(rec(raw.closed)?.counts) ?? {}),
    by_waiting_on: waiting ? take(waiting, Object.fromEntries(WAITING_ON.map((w) => [w, count]))) : undefined,
    issues: stages.length ? issueCounts(stages) : undefined,
  });
}

function aaCancelState(raw: unknown): string | undefined {
  const cases = list(rec(raw)?.cases);
  if (!cases?.length) return undefined;
  return cases.some((c) => rec(c)?.active === true) ? "open" : "resolved";
}

export function tripStatus(raw: Rec): Rec {
  const trip = rec(raw.trip);
  if (!trip) return {};
  const moves = list(raw.history)?.slice(-LAST_MOVES); // oldest first
  return compact({
    ...take(trip, {
      stage: code, stage_entered_at: moment, waiting_on: code, start_date: day, end_date: day, nights: count, destinations: codes,
    }),
    allowed_moves: codes(raw.allowed_moves),
    can_cancel: flag(raw.can_cancel),
    open_tasks: list(raw.tasks)?.filter((t) => rec(t)?.status === "open").length,
    passport_issues: count(rec(raw.passport_check)?.issues),
    cancellation_state: code(rec(raw.cancellation)?.status),
    aa_cancel_state: aaCancelState(raw.aa_cancel),
    aa_tour_retired_state: list(raw.aa_tour_retired)?.length ? "open" : undefined,
    history: moves?.map((m) => take(rec(m) ?? {}, { from_stage: code, to_stage: code, reason_code: code, at: moment })),
  });
}

/** The day of a moment in the agency's timezone; undefined when either cannot be read. */
function dayIn(at: string, timezone: unknown): unknown {
  if (typeof timezone !== "string") return undefined;
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date(at));
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return day(`${part("year")}-${part("month")}-${part("day")}`);
  } catch {
    return undefined; // an unknown timezone or a broken date
  }
}

export function myTasks(raw: Rec): Rec {
  const counts = rec(raw.counts);
  const buckets = rec(raw.buckets);
  const dated = Object.entries(buckets ?? {})
    .flatMap(([bucket, tasks]) => (list(tasks) ?? []).map((t) => ({ bucket, task: rec(t) ?? {} })))
    .filter(({ task }) => moment(task.due_at) !== undefined && Number.isFinite(Date.parse(task.due_at as string)))
    .sort((a, b) => Date.parse(a.task.due_at as string) - Date.parse(b.task.due_at as string));
  return compact({
    open: counts ? sum(Object.values(counts)) : undefined,
    overdue: count(counts?.overdue),
    next: buckets
      ? dated.slice(0, NEXT_TASKS).map(({ bucket, task }) =>
          compact({ due_on: dayIn(task.due_at as string, raw.timezone), overdue: bucket === "overdue", trip_id: uuid(task.trip_id) }))
      : undefined,
  });
}

export function tripInvoices(raw: Rec): Rec {
  return compact({
    invoices: list(raw.invoices)?.slice(0, INVOICES).map((item) => {
      const i = rec(item) ?? {};
      return compact({
        ...take(i, { kind: code, status: code, currency }),
        due_date: day(i.due_on),
        amount: money(i.total_amount),
        amount_paid: money(i.paid_amount),
      });
    }),
  });
}

export function onboardingProgress(raw: Rec): Rec {
  return compact({
    steps: list(raw.steps)?.map((s) => take(rec(s) ?? {}, { key: code, done: flag, required: flag })),
    duplicate_count: count(raw.duplicate_count),
  });
}

export function studioQuota(raw: Rec): Rec {
  return take(raw, {
    plan_tier: code, tours_per_month: count, rewrites_used: count, rewrites_remaining: count, resets_at: dayOrMoment,
  });
}

export function studioPieceState(raw: Rec): Rec {
  return compact({
    ...take(raw, { ready_state: code, channel: code, created_at: moment }),
    ai_generated: rec(raw.ai) ? true : undefined,
  });
}

/** CIS stores a Facebook error as "Facebook returned an error: <Facebook's text>": that text can repeat the page id the
 *  agency typed, so only the sentence before it is told. */
function channelError(value: unknown): string | undefined {
  const told = text(ERROR_TEXT_CHARS)(value);
  return typeof told === "string" ? told.replace(/^(\w+ returned an error):[\s\S]*$/, "$1") : undefined;
}

export function studioIntegrationStatus(raw: Rec, channel: string): Rec {
  const connected = flag(raw.connected);
  if (connected === undefined) return {};
  return {
    channel,
    connected,
    ...take(raw, { connected_at: moment, last_verified_at: moment, last_verify_error: channelError }),
  };
}
