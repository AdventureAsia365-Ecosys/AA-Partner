// web/lib/assistant/config.ts
// AA-704 — GET /crm/v1/assistant/config, read by the web server: the agency's switch, the limits and the questions left
// today. An answer of another shape counts as an error, so the assistant stays hidden (fail closed). The caps and the
// retention days it also carries are never handed on.
import type { WebConfig } from "../config";
import { crmCall, type ApiResult } from "../crmApi";
import type { Session } from "../session";
import { count, rec } from "./shapes";

export interface AssistantConfig {
  enabled: boolean;
  aiEnabled: boolean;
  maxQuestionChars: number;
  turnsLeftToday: number;
  toolTimeoutMs: number;
}

const CONFIG_TIMEOUT_MS = 5_000; // technical-constant: part of the 50 s of one question (lib/assistant/run.ts)

function parse(data: unknown): AssistantConfig | null {
  const raw = rec(data);
  const maxQuestionChars = count(raw?.max_question_chars);
  const turnsLeftToday = count(raw?.turns_left_today);
  const toolTimeoutMs = count(raw?.tool_timeout_ms);
  if (!raw || !maxQuestionChars || turnsLeftToday === undefined || !toolTimeoutMs) return null;
  return { enabled: raw.enabled === true, aiEnabled: raw.ai_enabled === true, maxQuestionChars, turnsLeftToday, toolTimeoutMs };
}

export async function readAssistantConfig(
  cfg: WebConfig,
  session: Session,
  fetchImpl?: typeof fetch,
): Promise<ApiResult<AssistantConfig>> {
  const r = await crmCall<unknown>(cfg, session, "GET", "assistant/config", { fetchImpl, timeoutMs: CONFIG_TIMEOUT_MS });
  if (!r.ok) return r;
  const config = parse(r.data);
  return config ? { ok: true, status: r.status, data: config } : { ok: false, status: 502, detail: "invalid_answer" };
}
