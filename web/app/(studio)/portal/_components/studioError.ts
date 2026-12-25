// web/app/(studio)/portal/_components/studioError.ts
// AA-1036 (R3) — how a studio error reaches the tenant in the UI language. The studio's API helpers (reviewListApi.ts,
// catalogApi.ts, marketplaceApi.ts) never throw an English sentence: they throw a StudioError with a message key of
// errors.messages.ts and the HTTP status, plus the API's own sentence (`detail`) when it sent one. The kit's
// ApiError (app/_kit/local/studio/api.ts) carries the same `detail`. The component turns any of them into text with
// plainError(e, fallback, lang).
import { ApiError, translator, type UiLang } from "@/app/_kit";
import { ERROR_MESSAGES } from "./errors.messages";

export type StudioErrorCode = keyof typeof ERROR_MESSAGES.en;

export class StudioError extends Error {
  readonly code: StudioErrorCode;
  readonly status: number;
  /** The API's own sentence (its `detail`), shown unchanged; "" when the API sent none. */
  readonly detail: string;
  /** AA-1126 L1: the day the plan's AI allowance resets (a 402 ai_quota_exhausted), else null. */
  readonly resetsAt: string | null;

  constructor(code: StudioErrorCode, status = 0, detail = "", resetsAt: string | null = null) {
    // The message is for logs and developers; the UI reads code/status/detail.
    super(detail || `${code}${status ? ` ${status}` : ""}`);
    this.name = "StudioError";
    this.code = code;
    this.status = status;
    this.detail = detail;
    this.resetsAt = resetsAt;
  }
}

/** AA-1126 L1: the CIS code of a request refused because the plan's AI writing allowance is used up (HTTP 402, body
 *  `{detail: {code, message, resets_at}}`, CIS api/core/ai_allowance.py). */
export const AI_QUOTA_EXHAUSTED = "ai_quota_exhausted";
const PAYMENT_REQUIRED = 402;

/** The StudioError of a refusal for a used-up AI allowance (a 402, or any status whose detail carries the code), with
 *  the reset day when the API sent one; null for any other answer. The UI shows its own sentence in the UI language
 *  and the Upgrade link (AllowanceHeld.tsx), never the API's object. */
export function allowanceError(status: number, body: unknown): StudioError | null {
  const d = (body as { detail?: unknown } | null)?.detail;
  const obj = d && typeof d === "object" ? (d as { code?: unknown; resets_at?: unknown }) : null;
  if (status !== PAYMENT_REQUIRED && obj?.code !== AI_QUOTA_EXHAUSTED) return null;
  const resetsAt = typeof obj?.resets_at === "string" ? obj.resets_at : null;
  return new StudioError("aiAllowanceUsed", status, "", resetsAt);
}

/** AA-1144 (D8): the CIS code of a tour copy edit that changes a tour fact (HTTP 422, body
 *  `{detail: {code, message, locked: [{field, fact, value}]}}`, CIS services/content_generation/t2_fact_lock.py). */
export const FACT_LOCKED = "fact_locked";

/** The StudioError of an edit refused because it changed a tour fact (factLocked, in the UI language), else null. */
export function factLockedError(status: number, body: unknown): StudioError | null {
  const d = (body as { detail?: unknown } | null)?.detail;
  const code = d && typeof d === "object" ? (d as { code?: unknown }).code : null;
  return code === FACT_LOCKED ? new StudioError("factLocked", status) : null;
}

/** True for the error of a used-up AI allowance (allowanceError). */
export function isAllowanceError(e: unknown): e is StudioError {
  return e instanceof StudioError && e.code === "aiAllowanceUsed";
}

/** The `detail` of an API error body when it is a sentence (a FastAPI 422 sends a list: not shown). */
export function detailOf(body: unknown): string {
  const d = (body as { detail?: unknown } | null)?.detail;
  return typeof d === "string" ? d.trim() : "";
}

/** AA-1338: the raw text of a failed call to the agency's own channel (a network library's message, a WordPress or
 *  Facebook error body) as the kind of failure the agency can act on. The raw text itself is never shown: it is for our
 *  logs (CIS keeps it in the publish log). */
export function channelFailure(raw: string): "channelUnreachable" | "channelRefused" | "channelFailed" {
  if (/cannot connect|name or service|name resolution|timed? ?out|connection (reset|refused)|server disconnected|ssl/i.test(raw)) return "channelUnreachable";
  if (/\b40[13]\b|\(190\)|unauthori[sz]ed|forbidden|access token|credential|password/i.test(raw)) return "channelRefused";
  return "channelFailed";
}

/** CIS's 502 when the channel did not confirm a removal: its sentence ends with the raw error of the call. */
const REMOVE_FAILED = /^Could not remove the post from [^:]+: /;

/** The error of an unpublish the channel refused, as a channelFailure; any other error unchanged. */
export function removeFailure(e: unknown): unknown {
  return e instanceof ApiError && REMOVE_FAILED.test(e.detail)
    ? new StudioError(channelFailure(e.detail.replace(REMOVE_FAILED, "")), e.status) : e;
}

/**
 * The tenant sentence of an error, in the UI language:
 *   - a StudioError → the API's own sentence when it sent one, else its message key in `lang`;
 *   - the kit's ApiError → the API's sentence, else "Request failed (status)" in `lang`;
 *   - a TypeError (the browser's "Failed to fetch", a bug) → `fallback`: never a sentence for the tenant;
 *   - any other Error / string → its text (the component already wrote it in `lang`), else `fallback`.
 * Drops the machine code the 409s of AA-986 start with ("tour_discontinued: …", "tour_paused: …").
 */
/** One lower-case word or snake_case code with no space: an API code, never text for the tenant. */
const MACHINE_CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/** AA-1240: the CIS code of a write the person's Content studio role may not make (403, api/middleware/tenant_role.py). */
export const STUDIO_ROLE_FORBIDDEN = "studio_role_forbidden";

/** True when an error is CIS's studio_role_forbidden refusal, whatever carried the code (the StudioError's or ApiError's
 *  detail or code, or a bare Error whose message is the code). */
export function isStudioRoleForbidden(e: unknown): boolean {
  if (e instanceof ApiError) return e.code === STUDIO_ROLE_FORBIDDEN || e.detail.trim() === STUDIO_ROLE_FORBIDDEN;
  if (e instanceof StudioError) return e.detail.trim() === STUDIO_ROLE_FORBIDDEN;
  if (e instanceof Error) return e.message.trim() === STUDIO_ROLE_FORBIDDEN;
  return typeof e === "string" && e.trim() === STUDIO_ROLE_FORBIDDEN;
}

export function plainError(e: unknown, fallback: string, lang: UiLang): string {
  // AA-1240: a role refusal has its own sentence in the UI language (never the code, never the fallback's "try again").
  return isStudioRoleForbidden(e) ? translator(ERROR_MESSAGES, lang)("studioRoleForbidden") : errorText(e, fallback, lang);
}

function errorText(e: unknown, fallback: string, lang: UiLang): string {
  let msg: string;
  if (e instanceof StudioError) {
    msg = e.detail || (translator(ERROR_MESSAGES, lang) as (k: string, ...a: unknown[]) => string)(e.code, e.status);
  } else if (e instanceof ApiError) {
    msg = e.detail || translator(ERROR_MESSAGES, lang)("requestFailed", e.status);
  } else if (e instanceof TypeError) {
    msg = "";
  } else {
    msg = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  }
  // AA-1221 (S300 audit B3-4): a bare machine code ("internal") is not a sentence: fallback.
  if (MACHINE_CODE.test(msg.trim())) msg = "";
  return (msg || fallback).replace(/^(tour_discontinued|tour_paused):\s*/, "");
}
