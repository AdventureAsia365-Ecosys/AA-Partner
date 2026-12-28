// AA-704 — a fake CRM API and CIS for the assistant's tests: answers by "METHOD path", every call recorded. No network.
import { vi } from "vitest";

export const AGENCY = "00000000-0000-4000-8000-0000000704aa";
export const OTHER_AGENCY = "00000000-0000-4000-8000-0000000704bb";
export const TURN = "00000000-0000-4000-8000-0000000704a3";
export const CIS = "https://cis.example.test";

export type Answer = Response | (() => Response) | "hang" | "down";

export interface Seen {
  key: string;
  headers: Headers;
  body: Record<string, unknown> | null;
}

export const CONFIG = {
  enabled: true, ai_enabled: true, max_question_chars: 500, max_tools_per_turn: 3, tool_timeout_ms: 4000, turns_per_day: 30,
  turns_left_today: 29, retention_days: 90,
};

export const closed = (over: Record<string, unknown> = {}) => ({
  turn_id: TURN, status: "closed", tools: [], calls: [], outcome: "answered", refusal_code: null, error_code: null,
  text: "Two trips wait on you.", sources: [], links: [], ai: { generated: true }, ...over,
});

export const planned = (...calls: { tool: string; args?: Record<string, unknown> }[]) => ({
  turn_id: TURN, status: "planned", tools: calls.map((c) => c.tool), calls: calls.map((c) => ({ args: {}, ...c })),
});

export const refusal = (status: number, detail: string, retryAfter?: string) => () =>
  Response.json({ detail, message: "x" }, { status, headers: retryAfter ? { "Retry-After": retryAfter } : {} });

export const ok = (body: unknown) => () => Response.json(body);

/** Answers by key ("GET me", "POST turns", "GET cis:v1/quota"); a list is used up in order. Unlisted = 500. */
export function fakeUpstream(routes: Record<string, Answer | Answer[]>) {
  const seen: Seen[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.startsWith(`${CIS}/`) ? `cis:${url.slice(CIS.length + 1)}` : url.replace(/^.*\/crm\/v1\//, "").replace(/^assistant\//, "");
    const key = `${init?.method ?? "GET"} ${path}`;
    seen.push({ key, headers: new Headers(init?.headers), body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const listed = routes[key];
    const answer = Array.isArray(listed) ? listed.shift() : listed;
    if (answer === "down") throw new TypeError("fetch failed");
    if (answer === "hang") {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    }
    if (answer === undefined) return Response.json({ detail: "error" }, { status: 500 });
    return typeof answer === "function" ? answer() : answer;
  });
  return { impl: impl as unknown as typeof fetch, seen, keys: () => seen.map((s) => s.key) };
}
