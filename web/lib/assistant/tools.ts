// web/lib/assistant/tools.ts
// AA-704 (root ADR 0026) — the assistant's ten look-ups, run by the web server between the two calls of a question. Only
// the ones the plan named, GET only, with the member's own session: the CRM reads through crmCall (lib/bff.ts), the
// Content studio reads through its allow-list (lib/studio/tenantRoutes.ts), so a look-up sees what the member's own pages
// see. An id comes from the page the member asked on, never from the plan. A read that fails, is late or has another
// shape is "unavailable" and the others go on. Nothing is logged: a result is the agency's data.
import type { WebConfig } from "../config";
import { crmCall } from "../crmApi";
import type { Session } from "../session";
import { exchange } from "../studio/studioSession";
import { matchTenantRoute } from "../studio/tenantRoutes";
import * as map from "./mappers";
import { rec, type Rec } from "./shapes";

export interface PlannedCall {
  tool: string;
  args: Rec;
}

export interface LookupResult {
  tool: string;
  status: "ok" | "unavailable";
  data?: Rec;
}

export interface LookupContext {
  cfg: WebConfig;
  session: Session;
  /** The ids the page holds (checked UUIDs), or null. */
  tripId: string | null;
  pieceId: string | null;
  /** The member has the Content studio of this same agency (lib/studioAccess.ts answered "yes"). */
  studio: boolean;
  /** crm.assistant.tool_timeout_ms: how long one look-up may take, a studio one with its sign-in exchange. */
  timeoutMs: number;
  fetchImpl: typeof fetch;
}

interface Reads {
  crm: (path: string, query?: URLSearchParams) => Promise<Rec | null>;
  cis: (path: string) => Promise<Rec | null>;
}

type Lookup = (reads: Reads, args: Rec, ctx: LookupContext) => Promise<Rec | null>;

const mapped = (raw: Rec | null, mapper: (raw: Rec) => Rec): Rec | null => (raw === null ? null : mapper(raw));

const OWNERS = ["anyone", "me"];
const WAITING_ON = ["any", "agency", "client", "aa", "supplier", "none"];
const CHANNELS = ["wordpress", "facebook"];
const STUDIO = "studio_";

const LOOKUPS = new Map<string, Lookup>([
  ["whoami", async (r) => mapped(await r.crm("me"), map.whoami)],
  ["ai_usage", async (r) => mapped(await r.crm("settings/ai"), map.aiUsage)],
  [
    "pipeline_overview",
    async (r, { owner = "anyone", waiting_on: waitingOn = "any" }) => {
      if (!OWNERS.includes(owner as string) || !WAITING_ON.includes(waitingOn as string)) return null;
      const query = new URLSearchParams({ owner: owner as string });
      if (waitingOn !== "any") query.set("waiting_on", waitingOn as string);
      return mapped(await r.crm("pipeline", query), map.pipelineOverview);
    },
  ],
  ["trip_status", async (r, _args, { tripId }) => (tripId ? mapped(await r.crm(`trips/${tripId}`), map.tripStatus) : null)],
  ["my_tasks", async (r) => mapped(await r.crm("tasks", new URLSearchParams({ scope: "mine", status: "open" })), map.myTasks)],
  [
    "trip_invoices",
    async (r, _args, { tripId }) => (tripId ? mapped(await r.crm(`trips/${tripId}/invoices`), map.tripInvoices) : null),
  ],
  ["onboarding_progress", async (r) => mapped(await r.crm("onboarding"), map.onboardingProgress)],
  ["studio_quota", async (r) => mapped(await r.cis("v1/quota"), map.studioQuota)],
  [
    "studio_piece_state",
    async (r, _args, { pieceId }) =>
      pieceId ? mapped(await r.cis(`v1/content-writing/pieces/${pieceId}`), map.studioPieceState) : null,
  ],
  [
    "studio_integration_status",
    async (r, { channel }) => {
      if (!CHANNELS.includes(channel as string)) return null;
      return mapped(await r.cis(`v1/integrations/${channel}`), (raw) => map.studioIntegrationStatus(raw, channel as string));
    },
  ],
]);

/** The names of the look-ups (a test keeps them equal to the API's). */
export const LOOKUP_NAMES: readonly string[] = [...LOOKUPS.keys()];

/** The member's studio token of this same agency, or null: a token of any other agency is never used. */
async function studioToken(ctx: LookupContext, signal: AbortSignal): Promise<string | null> {
  if (!ctx.studio || !ctx.cfg.cisApiUrl || !ctx.session.tid) return null;
  const bounded: typeof fetch = (input, init) =>
    ctx.fetchImpl(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal });
  const result = await exchange(ctx.cfg.cisApiUrl, ctx.session.at, ctx.session.tid, bounded);
  return result.ok && result.session.tenant_id === ctx.session.tid ? result.session.token : null;
}

async function cisRead(ctx: LookupContext, token: string, path: string, signal: AbortSignal): Promise<Rec | null> {
  if (!matchTenantRoute("GET", path)) return null;
  const res = await ctx.fetchImpl(`${ctx.cfg.cisApiUrl}/${path}`, {
    method: "GET",
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal,
  });
  return res.status === 200 ? rec(await res.json()) : null;
}

/**
 * One result per planned call, in the plan's order. The studio token is asked for once per question and only when the
 * plan names a studio look-up; no studio cookie is read or set (a CRM page's POST has no studio choice to follow).
 */
export async function runLookups(calls: readonly PlannedCall[], ctx: LookupContext): Promise<LookupResult[]> {
  const signal = AbortSignal.timeout(ctx.timeoutMs);
  const token = calls.some((c) => c.tool.startsWith(STUDIO)) ? studioToken(ctx, signal).catch(() => null) : Promise.resolve(null);
  const reads: Reads = {
    crm: async (path, query) => {
      const r = await crmCall<unknown>(ctx.cfg, ctx.session, "GET", path, {
        query,
        fetchImpl: ctx.fetchImpl,
        timeoutMs: ctx.timeoutMs,
      });
      return r.ok && r.status === 200 ? rec(r.data) : null;
    },
    cis: async (path) => {
      const t = await token;
      return t === null ? null : cisRead(ctx, t, path, signal);
    },
  };
  return Promise.all(
    calls.map(async ({ tool, args }): Promise<LookupResult> => {
      try {
        const data = await LOOKUPS.get(tool)?.(reads, args, ctx);
        if (data && Object.keys(data).length > 0) return { tool, status: "ok", data };
      } catch {
        // a broken read is an unavailable look-up, never a broken question
      }
      return { tool, status: "unavailable" };
    }),
  );
}
