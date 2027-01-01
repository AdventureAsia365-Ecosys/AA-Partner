// web/tests/inboxHarness.ts — AA-1333: the Inbox page in the browser for its tests (inboxPage, inboxMatch): invented
// conversations, a stand-in for the API behind fetch (the real BFF client runs), and the page's own buttons. A test file
// mocks next/navigation with ./inboxNav and calls setUpInbox() once.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { InboxView } from "@/components/inbox/InboxView";
import { clearDraftSaves } from "@/lib/draftSaves";
import { MESSAGES } from "@/lib/i18n";
import type { InboxQuery, InboxRow } from "@/lib/inbox";
import type { MailMessage } from "@/lib/mail";
import { clearTextDrafts } from "@/lib/textDrafts";
import { nav } from "./inboxNav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const EN = MESSAGES.en;
export const A = "1f0e0d0c-0b0a-4908-8706-050403020100";
export const B = "2f0e0d0c-0b0a-4908-8706-050403020100";
export const CLIENT = "3f0e0d0c-0b0a-4908-8706-050403020100";
export const TRIP = "4f0e0d0c-0b0a-4908-8706-050403020100";
export const QUERY: InboxQuery = { view: "needs_reply", mine: false, channel: null, cursor: null };

export const row = (over: Partial<InboxRow>): InboxRow => ({
  conversation_id: A, trip_id: TRIP, traveler_id: CLIENT, channel: "email", last_message_at: "2031-10-26T08:00:00Z", message_count: 2,
  held_count: 0, last_direction: "in", unmatched: false, needs_reply: true, waiting_since: "2031-10-25T08:00:00Z", client_name: "Mira Oakfield",
  trip: { title: "Invented Lake Loop", stage: "proposal", start_date: "2031-12-01" }, ...over,
});
export const message = (over: Partial<MailMessage>): MailMessage => ({
  message_id: "5f0e0d0c-0b0a-4908-8706-050403020100", direction: "in", status: "received", sender_kind: null, author_member_id: null,
  subject: "Our lake trip", text: "Can we add a day?", html: null, from: "mira@guest.example", to: [], attachments: [], attachment_notes: [],
  failure_code: null, imported: false, match_method: null, occurred_at: "2031-10-26T08:00:00Z", sent_at: null, updated_at: "2031-10-26T08:00:00Z",
  ...over,
});
export const facts = {
  client_name: "Mira Oakfield",
  trip: { title: "Invented Lake Loop", stage: "proposal", start_date: "2031-12-01", end_date: "2031-12-06", closed: false },
};
export const threads: Record<string, Record<string, unknown>> = {};
export const thread = (id: string, over: Record<string, unknown> = {}) => {
  threads[id] = { conversation_id: id, trip_id: TRIP, traveler_id: CLIENT, agency_supplier_id: null, channel: "email", messages: [message({})], can_reply: true, facts, ...over };
};
export const unmatched = { trip_id: null, traveler_id: null, can_reply: false, facts: { client_name: null, trip: null } };

export type Call = { method: string; url: string; body: Record<string, unknown> | undefined };
/** What the page asked for, in order. */
export const calls: Call[] = [];
/** A test's own answer to a call; undefined: the usual one. */
export const server: { answer: (call: Call) => Response | Promise<Response> | undefined } = { answer: () => undefined };
let root: Root;
/** The page. */
export const c = document.createElement("div");
export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
export const ready = { available: true, reason: null };

/** Registers the set-up and the clean-up of every test of the file that calls it. */
export function setUpInbox() {
  beforeEach(() => {
    calls.length = 0;
    server.answer = () => undefined;
    nav.search = "";
    nav.refresh = 0;
    nav.pushed = [];
    clearTextDrafts();
    clearDraftSaves();
    for (const k of Object.keys(threads)) delete threads[k];
    thread(A);
    thread(B, { facts: { client_name: "Theo Larkspur", trip: null }, trip_id: null });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const own = await server.answer(call);
      if (own) return own;
      if (url.includes("messaging/compose")) return json(200, { traveler_id: CLIENT, channels: { sms: ready, whatsapp: ready }, templates: [] });
      const id = Object.keys(threads).find((k) => url.endsWith(`conversations/${k}/messages`));
      if (id) return json(200, threads[id]);
      return call.method === "GET" ? json(404, { detail: "conversation_not_found" }) : json(202, { conversation_id: A });
    }));
    vi.spyOn(window.history, "pushState").mockImplementation((_s, _t, href) => {
      nav.search = String(href).split("?")[1] ?? "";
      nav.render();
    });
    document.body.appendChild(c);
    root = createRoot(c);
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}

type Props = { rows?: InboxRow[]; query?: Partial<InboxQuery>; role?: string; next?: string | null; keptDays?: number | null };
export async function show({ rows = [row({}), row({ conversation_id: B, client_name: "Theo Larkspur", trip: null, trip_id: null })], query = {}, role = "agent", next = null, keptDays = null }: Props = {}) {
  nav.render = () =>
    root.render(
      createElement(ToastProvider, null, createElement(InboxView, { query: { ...QUERY, ...query }, page: { conversations: rows, next_cursor: next }, savedReplies: [], keptDays, role, lang: "en", locale: "en-AU" })),
    );
  await act(async () => nav.render());
}
export const q = (id: string) => c.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const press = (el: Element | null | undefined) => act(async () => (el!.closest("button") as HTMLButtonElement).click());
export const open = (id: string) => press(q(`inbox-${id}`));
export const button = (label: string) => Array.from(c.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
export const area = () => c.querySelector("textarea") as HTMLTextAreaElement;
export const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area(), value);
    area().dispatchEvent(new Event("input", { bubbles: true }));
  });
export const reads = () => calls.filter((x) => x.method === "GET" && x.url.endsWith("/messages")).map((x) => x.url);
export const posts = (part: string) => calls.filter((x) => x.method === "POST" && x.url.includes(part));
