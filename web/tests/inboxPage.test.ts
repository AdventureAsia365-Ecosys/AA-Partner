// @vitest-environment jsdom
// AA-1333: the Inbox page: what its URL asks for, a list that shows no more than it may, a conversation read once and
// only on a click, the reply written in its own conversation, and a message or an unsent text that is never lost when
// another conversation is opened. Invented names only.
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { InboxView } from "@/components/inbox/InboxView";
import { MESSAGES } from "@/lib/i18n";
import { inboxApiQuery, inboxHref, openConversation, openHref, parseInboxQuery, removalRefusal, tripPrefill, type InboxQuery, type InboxRow } from "@/lib/inbox";
import { matchBff } from "@/lib/bff";
import { unmatchedKeptDays, type Rule } from "@/lib/lifecycle";
import { replySubject, type MailMessage } from "@/lib/mail";
import { clearDraftSaves, DRAFT_WAIT_MS } from "@/lib/draftSaves";
import { answeredTextDraft, clearTextDrafts, keepTextDraft, readTextDraft, restoreTextDraft, sendingTextDraft } from "@/lib/textDrafts";

const nav = vi.hoisted(() => ({ search: "", refresh: 0, pushed: [] as string[], render: () => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => (nav.refresh += 1), push: (href: string) => nav.pushed.push(href), replace: () => {} }),
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/inbox",
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EN = MESSAGES.en;
const A = "1f0e0d0c-0b0a-4908-8706-050403020100";
const B = "2f0e0d0c-0b0a-4908-8706-050403020100";
const CLIENT = "3f0e0d0c-0b0a-4908-8706-050403020100";
const TRIP = "4f0e0d0c-0b0a-4908-8706-050403020100";
const QUERY: InboxQuery = { view: "needs_reply", mine: false, channel: null, cursor: null };

const row = (over: Partial<InboxRow>): InboxRow => ({
  conversation_id: A, trip_id: TRIP, traveler_id: CLIENT, channel: "email", last_message_at: "2031-10-26T08:00:00Z", message_count: 2,
  held_count: 0, last_direction: "in", unmatched: false, needs_reply: true, waiting_since: "2031-10-25T08:00:00Z", client_name: "Mira Oakfield",
  trip: { title: "Invented Lake Loop", stage: "proposal", start_date: "2031-12-01" }, ...over,
});
const message = (over: Partial<MailMessage>): MailMessage => ({
  message_id: "5f0e0d0c-0b0a-4908-8706-050403020100", direction: "in", status: "received", sender_kind: null, author_member_id: null,
  subject: "Our lake trip", text: "Can we add a day?", html: null, from: "mira@guest.example", to: [], attachments: [], attachment_notes: [],
  failure_code: null, imported: false, match_method: null, occurred_at: "2031-10-26T08:00:00Z", sent_at: null, updated_at: "2031-10-26T08:00:00Z",
  ...over,
});
const facts = {
  client_name: "Mira Oakfield",
  trip: { title: "Invented Lake Loop", stage: "proposal", start_date: "2031-12-01", end_date: "2031-12-06", closed: false },
};
const threads: Record<string, Record<string, unknown>> = {};
const thread = (id: string, over: Record<string, unknown> = {}) => {
  threads[id] = { conversation_id: id, trip_id: TRIP, traveler_id: CLIENT, agency_supplier_id: null, channel: "email", messages: [message({})], can_reply: true, facts, ...over };
};
const unmatched = { trip_id: null, traveler_id: null, can_reply: false, facts: { client_name: null, trip: null } };

type Call = { method: string; url: string; body: Record<string, unknown> | undefined };
let calls: Call[] = [];
let answer: (call: Call) => Response | Promise<Response> | undefined;
let root: Root;
let c: HTMLElement;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ready = { available: true, reason: null };

beforeEach(() => {
  calls = [];
  answer = () => undefined;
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
    const own = await answer(call);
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
  c = document.createElement("div");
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

type Props = { rows?: InboxRow[]; query?: Partial<InboxQuery>; role?: string; next?: string | null; keptDays?: number | null };
async function show({ rows = [row({}), row({ conversation_id: B, client_name: "Theo Larkspur", trip: null, trip_id: null })], query = {}, role = "agent", next = null, keptDays = null }: Props = {}) {
  nav.render = () =>
    root.render(
      createElement(ToastProvider, null, createElement(InboxView, { query: { ...QUERY, ...query }, page: { conversations: rows, next_cursor: next }, savedReplies: [], keptDays, role, lang: "en", locale: "en-AU" })),
    );
  await act(async () => nav.render());
}
const q = (id: string) => c.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (el: Element | null | undefined) => act(async () => (el!.closest("button") as HTMLButtonElement).click());
const open = (id: string) => press(q(`inbox-${id}`));
const button = (label: string) => Array.from(c.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
const area = () => c.querySelector("textarea") as HTMLTextAreaElement;
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area(), value);
    area().dispatchEvent(new Event("input", { bubbles: true }));
  });
const reads = () => calls.filter((x) => x.method === "GET" && x.url.endsWith("/messages")).map((x) => x.url);
const posts = (part: string) => calls.filter((x) => x.method === "POST" && x.url.includes(part));

describe("the URL", () => {
  it("reads the filters, and takes an unknown value for the default", () => {
    expect(parseInboxQuery({})).toEqual(QUERY);
    expect(parseInboxQuery({ view: "all", mine: "true", channel: "sms", cursor: "x" })).toEqual({ view: "all", mine: true, channel: "sms", cursor: "x" });
    expect(parseInboxQuery({ view: "nope", mine: "1", channel: "fax" })).toEqual(QUERY);
  });
  it("a filter change starts at the first page with nothing open; the API always gets a view", () => {
    const q2: InboxQuery = { view: "all", mine: true, channel: "sms", cursor: "x" };
    expect(inboxApiQuery(q2).toString()).toBe("view=all&mine=true&channel=sms&cursor=x");
    expect(inboxHref(q2, { channel: null })).toBe("/inbox?view=all&mine=true");
    expect(inboxHref(QUERY)).toBe("/inbox");
    expect(openHref("view=all&c=old", A)).toBe(`/inbox?view=all&c=${A}`);
    expect(openHref(`c=${A}`, null)).toBe("/inbox");
  });
  it("only an id opens a conversation (it goes into a request path)", () => {
    expect(openConversation(A)).toBe(A);
    for (const bad of [null, "", "../members", `${A}/link`]) expect(openConversation(bad)).toBeNull();
  });
  it("a reply names the last subject that came in, with one Re: and without the trip tag", () => {
    const ask = (subject: string | null) => message({ subject });
    expect(replySubject([ask("First"), ask("RE: re: Our lake trip [ref:abcd1234]"), message({ direction: "out", subject: "Ours" })])).toBe("Re: Our lake trip");
    expect(replySubject([ask(null)])).toBe("");
    expect(replySubject([])).toBe("");
  });
});

describe("the list", () => {
  it("shows names, trip, channel and waiting time; reads nothing until a row is clicked", async () => {
    await show();
    const text = q(`inbox-${A}`)!.textContent!;
    for (const part of ["Mira Oakfield", "Invented Lake Loop", "E-mail", "2 messages", "25 Oct 2031"]) expect(text).toContain(part);
    expect(q(`inbox-${B}`)!.textContent).toContain(EN["inbox.noTrip"]);
    expect(q("inbox-unmatched-note")).toBeNull();
    expect(calls).toEqual([]);
  });
  it("an unmatched row says so, with who wrote and about what, and the page says why it shows them", async () => {
    const lost = row({ ...unmatched, unmatched: true, client_name: null, trip: null, sender: "Ann <ann@guest.example>", subject: null, preview: "Hello, a trip in May" });
    await show({ rows: [lost, row({ conversation_id: B, client_name: null, supplier_name: "Oak Transfers", traveler_id: null })] });
    const text = q(`inbox-${A}`)!.textContent!;
    for (const part of ["ann@guest.example", EN["inbox.noSubject"], "Hello, a trip in May", EN["inbox.notMatched"]]) expect(text).toContain(part);
    expect(q("inbox-unmatched-note")).not.toBeNull();
    expect(q(`inbox-${B}`)!.textContent).toContain("Supplier: Oak Transfers");
  });
  it("says what an empty list means, per view and with filters on", async () => {
    await show({ rows: [] });
    expect(c.textContent).toContain(EN["inbox.empty.needs_reply"]);
    await show({ rows: [], query: { view: "unmatched" } });
    expect(c.textContent).toContain(EN["inbox.empty.unmatched"]);
    await show({ rows: [], query: { mine: true } });
    expect(c.textContent).toContain(EN["inbox.empty.filtered"]);
  });
  it("links the views and the pages, and drops one filter from its chip", async () => {
    await show({ query: { view: "all", mine: true, channel: "email", cursor: "p2" }, next: "p3" });
    expect(c.querySelector('a[href="/inbox?view=unmatched&mine=true&channel=email"]')).not.toBeNull();
    expect(q("inbox-older")!.getAttribute("href")).toBe("/inbox?view=all&mine=true&channel=email&cursor=p3");
    expect(q("inbox-newest")!.getAttribute("href")).toBe("/inbox?view=all&mine=true&channel=email");
    await press(c.querySelector('[data-kit-filter-chip="mine"]'));
    expect(nav.pushed).toEqual(["/inbox?view=all&channel=email"]);
  });
});

describe("the height of the page", () => {
  it("is what the shell leaves, never the window less a number: the layout's banners stand above it", () => {
    const css = readFileSync(path.resolve(__dirname, "..", "app", "globals.css"), "utf8");
    const rules = css.split("}").filter((r) => r.includes("data-inbox"));
    expect(rules.some((r) => r.includes('[data-kit-shell="column"]:has([data-inbox="page"]'))).toBe(true);
    expect(rules.filter((r) => /calc\(\s*100d?vh/.test(r))).toEqual([]);
  });
});

describe("an open conversation", () => {
  it("is read once, shows the trip beside it, and is answered in place with the subject filled in", async () => {
    await show();
    await open(A);
    expect(nav.search).toBe(`c=${A}`);
    expect(reads()).toEqual([`/bff/conversations/${A}/messages`]);
    expect(q("inbox-with")!.querySelector("a")!.getAttribute("href")).toBe(`/clients/${CLIENT}`);
    expect(q("inbox-trip")!.querySelector("a")!.getAttribute("href")).toBe(`/pipeline/${TRIP}`);
    expect(q("inbox-link-trip")).toBeNull();
    expect((c.querySelector('input[maxlength="300"]') as HTMLInputElement).value).toBe("Re: Our lake trip");
    expect(button(EN["messages.discard"])).toBeUndefined();
    await type("Yes, one more day is fine.");
    await press(button(EN["messages.send"]));
    expect(posts("/bff/messages")[0].body).toMatchObject({ conversation_id: A, subject: "Re: Our lake trip", body: "Yes, one more day is fine." });
    expect(posts("/bff/messages")[0].body).not.toHaveProperty("trip_id");
  });
  it("opens from the URL, and Back returns to the list on its row", async () => {
    nav.search = `view=all&c=${A}`;
    await show({ query: { view: "all" } });
    expect(q("crm-inbox")!.hasAttribute("data-open")).toBe(true);
    await press(q("inbox-back"));
    expect(nav.search).toBe("view=all");
    expect(q("crm-inbox")!.hasAttribute("data-open")).toBe(false);
    expect((document.activeElement as HTMLElement).dataset.conversation).toBe(A);
  });
  it("says that a conversation is not there, and offers Retry when it could not be read", async () => {
    delete threads[A];
    await show();
    await open(A);
    expect(q("inbox-not-found")).not.toBeNull();
    answer = () => json(503, { detail: "down" });
    await open(B);
    expect(q("inbox-thread-error")).not.toBeNull();
    answer = () => undefined;
    await press(q("inbox-thread-error")!.querySelector("button"));
    expect(q("inbox-with")!.textContent).toContain("Theo Larkspur");
  });
  it("without a mailbox, a refused message links to the setting and stays on screen", async () => {
    answer = (x) => (x.method === "POST" ? json(409, { detail: "mailbox_not_connected" }) : undefined);
    await show();
    await open(A);
    await type("Yes");
    await press(button(EN["messages.send"]));
    expect(q("messages-connect-mailbox")!.getAttribute("href")).toBe("/settings/mailbox");
    expect(area().value).toBe("Yes");
  });
  it("a member who cannot reply reads the thread and gets a sentence, no composer", async () => {
    thread(A, { can_reply: false });
    await show({ role: "assistant" });
    await open(A);
    expect(c.textContent).toContain("Can we add a day?");
    expect(q("inbox-no-reply")!.textContent).toBe(EN["inbox.noReply.assistant"]);
    expect(area()).toBeNull();
    thread(B, { can_reply: false, channel: "sms" });
    await show({ role: "agent" });
    await open(B);
    expect(q("inbox-no-reply")!.textContent).toBe(EN["inbox.noReply.other"]);
    expect(calls.some((x) => x.url.includes("messaging/compose"))).toBe(false);
  });
});

describe("linking", () => {
  it("an unmatched thread is linked to a client found by name, and can then be answered", async () => {
    thread(A, unmatched);
    answer = (x) => {
      if (x.url.includes("travelers/search")) return json(200, { items: [{ traveler_id: CLIENT, display_name: "Mira Oakfield" }] });
      if (x.url.endsWith("/link")) thread(A, { trip_id: null, facts: { client_name: "Mira Oakfield", trip: null } });
      return undefined;
    };
    await show();
    await open(A);
    expect(q("inbox-with")!.textContent).toBe("mira@guest.example");
    expect(area()).toBeNull();
    (c.querySelector('input[name="q"]') as HTMLInputElement).value = " Mira ";
    await press(q("inbox-find"));
    expect(posts("travelers/search")[0].body).toEqual({ q: "Mira" });
    await press(q(`inbox-link-${CLIENT}`));
    expect(posts("/link")[0]).toMatchObject({ url: `/bff/conversations/${A}/link`, body: { traveler_id: CLIENT } });
    expect(q("inbox-linked")!.textContent).toBe(EN["inbox.linked"]);
    expect(q("inbox-match")).toBeNull();
    expect(area()).not.toBeNull();
    expect(nav.refresh).toBe(1);
  });
  it("says so when no client fits or the search failed", async () => {
    thread(A, unmatched);
    answer = (x) => (x.url.includes("travelers/search") ? json(200, { items: [] }) : undefined);
    await show();
    await open(A);
    (c.querySelector('input[name="q"]') as HTMLInputElement).value = "Nobody";
    await press(q("inbox-find"));
    expect(c.textContent).toContain(EN["inbox.noClient"]);
    answer = (x) => (x.url.includes("travelers/search") ? json(503, { detail: "down" }) : undefined);
    (c.querySelector('input[name="q"]') as HTMLInputElement).value = "Nobody";
    await press(q("inbox-find"));
    expect(c.textContent).toContain(EN["mail.error.other"]);
    expect(c.textContent).not.toContain(EN["inbox.noClient"]);
  });
  it("a client's thread on no trip goes to one of their trips, and what is being written stays", async () => {
    answer = (x) => {
      if (x.url.includes(`travelers/${CLIENT}`)) return json(200, { traveler: {}, trips: [{ trip_id: TRIP, title: "Lake walks", stage: "lost", role: "lead" }] });
      if (x.url.endsWith("/link")) thread(B);
      return undefined;
    };
    await show();
    await open(B);
    await type("Half an answer");
    expect(calls.some((x) => x.url.includes("travelers/"))).toBe(false);
    await press(q("inbox-link-trip"));
    await press(q(`inbox-link-${TRIP}`));
    expect(posts("/link")[0].body).toEqual({ traveler_id: CLIENT, trip_id: TRIP });
    expect(q("inbox-trip")!.textContent).toContain("Invented Lake Loop");
    expect(area().value).toBe("Half an answer");
  });
  it("a client without a trip is told to start one", async () => {
    answer = (x) => (x.url.includes("travelers/") ? json(200, { traveler: {}, trips: [] }) : undefined);
    await show();
    await open(B);
    await press(q("inbox-link-trip"));
    expect(q("inbox-no-trips")!.textContent).toBe(EN["inbox.noTrips"]);
  });
});

describe("an unmatched conversation that is a new client, or nobody", () => {
  const BLOCK = "6f0e0d0c-0b0a-4908-8706-050403020100";
  const lost = (over: Partial<InboxRow> = {}) => row({ ...unmatched, unmatched: true, client_name: null, trip: null, sender: "mira@guest.example", ...over });
  const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`); // a dialog stands outside the page
  const byText = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  const sent = (method: string) => calls.filter((x) => x.method === method).map((x) => x.url);
  async function openLost(role = "agent") {
    thread(A, unmatched);
    await show({ rows: [lost(), row({ conversation_id: B })], role });
    await open(A);
  }
  async function createTrip() {
    await press(el("new-trip-open")!.querySelector("button"));
    await act(async () => {
      const name = el("new-trip-name") as HTMLInputElement;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Mira Oakfield");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      const box = el("new-trip-consent")!;
      (box.matches("input") ? box : box.querySelector("input"))!.click();
    });
    await act(async () => el("new-trip-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  }
  const made = (x: Call) => {
    if (x.url.endsWith("trip-sources")) return json(200, { sources: [{ code: "phone", channel: "phone", label: null }, { code: "email", channel: "email", label: null }] });
    if (x.method === "POST" && x.url.endsWith("/trips")) return json(201, { trip_id: TRIP, traveler_id: CLIENT, title: "New inquiry" });
    return undefined;
  };

  it("becomes a client with a trip: the address is filled in, the consent is not, and the Inbox stays", async () => {
    answer = (x) => {
      if (x.url.endsWith("/link")) thread(A);
      return made(x);
    };
    await openLost("assistant");
    await press(el("new-trip-open")!.querySelector("button"));
    expect((el("new-trip-email") as HTMLInputElement).value).toBe("mira@guest.example");
    expect((el("new-trip-name") as HTMLInputElement).value).toBe("");
    await press(byText(EN["newTrip.cancel"])); // nothing was typed: it closes without a question
    expect(el("new-trip-form")).toBeNull();
    await createTrip();
    expect(posts("/trips")[0].body).toMatchObject({ client: { display_name: "Mira Oakfield", email: "mira@guest.example" }, source: "email", contact_consent: true });
    expect(posts("/link").map((x) => x.body)).toEqual([{ traveler_id: CLIENT, trip_id: TRIP }]);
    expect(nav.pushed).toEqual([]);
    expect(nav.search).toBe(`c=${A}`);
    expect(q("inbox-trip")!.textContent).toContain("Invented Lake Loop");
    expect(area()).not.toBeNull();
  });
  it("a link that fails after the trip exists is offered again on its own; nothing is created twice", async () => {
    let down = true;
    answer = (x) => {
      if (x.url.endsWith("/link")) {
        if (down) return json(503, { detail: "down" });
        thread(A);
      }
      return made(x);
    };
    await openLost();
    await createTrip();
    expect(q("inbox-created")!.textContent).toContain(EN["inbox.createdNotLinked"]);
    expect(el("new-trip-open")).toBeNull();
    down = false;
    await press(q("inbox-link-again"));
    expect(posts("/trips")).toHaveLength(1);
    expect(posts("/link").map((x) => x.body)).toEqual([{ traveler_id: CLIENT, trip_id: TRIP }, { traveler_id: CLIENT, trip_id: TRIP }]);
    expect(q("inbox-created")).toBeNull();
    expect(q("inbox-trip")).not.toBeNull();
  });
  it("Delete puts it in the trash at once, closes it, and Undo brings it back", async () => {
    answer = (x) => (x.method === "DELETE" ? json(200, { kind: "conversation", id: A, purge_after: "2031-11-25T08:00:00Z" }) : undefined);
    await openLost();
    await press(q("inbox-delete"));
    expect(sent("DELETE")).toEqual([`/bff/conversations/${A}`]);
    expect(nav.search).toBe("");
    expect(nav.refresh).toBe(1);
    expect(document.activeElement).toBe(c.querySelector('[data-inbox="list"]'));
    expect(document.body.textContent).toContain("You can restore it until 25 Nov 2031");
    await press(byText(EN["confirm.undo"]));
    expect(sent("POST")).toEqual([`/bff/trash/conversation/${A}/restore`]);
    expect(sent("DELETE")).toHaveLength(1);
    expect(nav.refresh).toBe(2);
    expect(document.body.textContent).toContain(EN["inbox.undone"]);
  });
  it("Block names the address and asks first; Undo restores the conversation and unblocks", async () => {
    answer = (x) => (x.url.endsWith("/block-sender") ? json(200, { blocked_sender_id: BLOCK, sender: "mira@guest.example", already_blocked: false, purge_after: "2031-11-25T08:00:00Z" }) : undefined);
    await openLost("owner");
    await press(q("inbox-block"));
    expect(document.body.textContent).toContain("Block mira@guest.example?");
    expect(sent("POST")).toEqual([]);
    const ask = el("inbox-block-confirm")!;
    await press(Array.from(ask.querySelectorAll("button")).find((b) => b.textContent?.trim() === EN["inbox.block"]));
    expect(sent("POST")).toEqual([`/bff/conversations/${A}/block-sender`]);
    expect(nav.search).toBe("");
    await press(byText(EN["confirm.undo"]));
    expect(sent("POST")).toContain(`/bff/trash/conversation/${A}/restore`);
    expect(sent("DELETE")).toEqual([`/bff/blocked-senders/${BLOCK}`]);
  });
  it("Undo keeps a block that was there before, and can be tried again when it did not get through", async () => {
    let down = true;
    answer = (x) => {
      if (x.url.endsWith("/block-sender")) return json(200, { blocked_sender_id: BLOCK, sender: "mira@guest.example", already_blocked: true, purge_after: "2031-11-25T08:00:00Z" });
      return down && x.url.endsWith("/restore") ? json(503, { detail: "down" }) : undefined;
    };
    await openLost();
    await press(q("inbox-block"));
    await press(Array.from(el("inbox-block-confirm")!.querySelectorAll("button")).find((b) => b.textContent?.trim() === EN["inbox.block"]));
    await press(byText(EN["confirm.undo"]));
    expect(document.body.textContent).toContain(EN["inbox.undoFailed"]);
    down = false;
    await press(byText(EN["inbox.undoAgain"]));
    expect(document.body.textContent).toContain(EN["inbox.undone"]);
    expect(sent("DELETE")).toEqual([]);
  });
  it("a refusal says why and the conversation stays open", async () => {
    answer = (x) => (x.method === "DELETE" ? json(409, { detail: "legal_hold" }) : undefined);
    await openLost();
    await press(q("inbox-delete"));
    expect(q("inbox-remove-error")!.textContent).toBe(EN["inbox.refused.legal_hold"]);
    expect(nav.search).toBe(`c=${A}`);
    expect(removalRefusal(409, "sender_is_client")).toBe("inbox.refused.sender_is_client");
    expect(removalRefusal(404, "conversation_not_found")).toBe("inbox.notFound");
    expect(removalRefusal(403, "not_allowed_for_role")).toBe("inbox.refused.role");
    expect(removalRefusal(0, "network")).toBe("inbox.refused.other");
  });
  it("a Delete whose answer comes after another conversation was opened leaves that one open", async () => {
    let reply: (r: Response) => void = () => {};
    answer = (x) => (x.method === "DELETE" ? new Promise((r) => (reply = r)) : undefined);
    await openLost();
    await press(q("inbox-delete"));
    await open(B);
    await act(async () => reply(json(200, { purge_after: "2031-11-25T08:00:00Z" })));
    expect(nav.search).toBe(`c=${B}`);
    expect(q("inbox-thread-scroll")).not.toBeNull();
  });
  it("an assistant links only; a text message and a mail without a sender cannot be blocked", async () => {
    await openLost("assistant");
    expect(q("inbox-find")).not.toBeNull();
    expect(q("inbox-delete")).toBeNull();
    expect(q("inbox-block")).toBeNull();
    await press(q("inbox-back"));
    thread(A, { ...unmatched, channel: "sms" });
    await show({ rows: [lost({ channel: "sms" })], role: "owner" });
    await open(A);
    expect(q("inbox-delete")).toBeNull();
    await press(q("inbox-back"));
    thread(A, { ...unmatched, messages: [message({ from: null })] });
    await show({ rows: [lost()], role: "owner" });
    await open(A);
    expect(q("inbox-delete")).not.toBeNull();
    expect(q("inbox-block")).toBeNull();
  });
  it("the blocked senders are read on a click, by owner and agent, and unblocked one by one", async () => {
    answer = (x) => (x.method === "GET" && x.url.includes("blocked-senders") ? json(200, { blocked_senders: [{ blocked_sender_id: BLOCK, sender: "ads@offers.example", blocked_at: "2031-10-26T08:00:00Z" }], total: 1 }) : undefined);
    await show({ rows: [lost()], query: { view: "unmatched" }, role: "assistant" });
    expect(q("inbox-blocked")).toBeNull();
    await show({ rows: [lost()], query: { view: "unmatched" } });
    expect(calls).toEqual([]);
    await press(q("inbox-blocked-open"));
    expect(q("inbox-blocked")!.textContent).toContain("ads@offers.example");
    const was = answer;
    answer = (x) => (x.method === "DELETE" ? json(503, { detail: "down" }) : was(x));
    await press(q(`inbox-unblock-${BLOCK}`));
    expect(q("inbox-blocked")!.textContent).toContain(EN["inbox.unblockFailed"]);
    answer = was;
    await press(q(`inbox-unblock-${BLOCK}`));
    expect(sent("DELETE").at(-1)).toBe(`/bff/blocked-senders/${BLOCK}`);
    expect(q("inbox-blocked")!.textContent).toContain(EN["inbox.blockedNone"]);
  });
  it("a list of blocked senders that cannot be read says so, with Retry", async () => {
    answer = (x) => (x.url.includes("blocked-senders") ? json(503, { detail: "down" }) : undefined);
    await show({ rows: [], query: { view: "unmatched" } });
    await press(q("inbox-blocked-open"));
    expect(q("inbox-blocked-error")).not.toBeNull();
    expect(q("inbox-blocked")!.textContent).not.toContain(EN["inbox.blockedNone"]);
  });
  it("the list says how long unmatched mail is kept, and nothing while no deletion runs", async () => {
    const rule: Rule = { code: "unmatched_messages", window: "days", amount: 77, mechanism: "moved_to_trash", enforced_by: "crm_lifecycle", setting: null };
    expect(unmatchedKeptDays({ rules: [rule], deletion_dry_run: false })).toBe(77);
    expect(unmatchedKeptDays({ rules: [rule], deletion_dry_run: true })).toBeNull();
    expect(unmatchedKeptDays({ rules: [], deletion_dry_run: false })).toBeNull();
    await show({ rows: [lost()], query: { view: "unmatched" }, keptDays: 77 });
    expect(q("inbox-unmatched-note")!.textContent).toContain("77 days");
  });
  it("prefills a number only when it is one, and the BFF lets exactly these four calls through", () => {
    expect(tripPrefill("sms", "+61000000001")).toEqual({ phone: "+61000000001", source: "phone" });
    expect(tripPrefill("whatsapp", "AGENT-X")).toEqual({ source: "whatsapp" });
    expect(tripPrefill(undefined, null)).toEqual({ source: "email" });
    const allowed: [string, string][] = [["DELETE", `conversations/${A}`], ["POST", `conversations/${A}/block-sender`], ["GET", "blocked-senders"], ["DELETE", `blocked-senders/${A}`]];
    for (const [method, url] of allowed) expect(matchBff(method, url), `${method} ${url}`).not.toBeNull();
    for (const [method, url] of [["DELETE", "conversations"], ["POST", "blocked-senders"], ["GET", `conversations/${A}`]]) expect(matchBff(method, url)).toBeNull();
  });
});

describe("leaving a conversation", () => {
  const left = () => c.querySelector<HTMLElement>('[data-testid^="inbox-left-"]');
  const undo = () => press(c.querySelector('[data-testid^="inbox-left-"][data-testid$="-undo"]'));

  it("keeps Undo of a sent e-mail on screen; Undo brings it back as the thread's draft", async () => {
    await show();
    await open(A);
    await type("Sent too early");
    await press(button(EN["messages.send"]));
    expect(left()).toBeNull();
    await open(B);
    expect(left()!.textContent).toContain("Your message to Mira Oakfield is on its way.");
    await undo();
    const id = String(posts("/bff/messages")[0].body!.message_id);
    expect(posts("/undo")[0].url).toBe(`/bff/messages/${id}/undo`);
    expect(left()!.textContent).toContain("was not sent");
    expect(reads()).toHaveLength(2); // the thread on screen is not read again
    thread(A, { messages: [message({}), message({ message_id: id, status: "draft_autosaved", direction: "out", subject: "Re: Our lake trip", text: "Sent too early" })] });
    await press(button(EN["inbox.left.open"]));
    expect(area().value).toBe("Sent too early");
  });
  it("a message on its way leaves the screen when its Undo time is over, and the list is read again", async () => {
    vi.useFakeTimers();
    await show();
    await open(A);
    await type("Fine");
    await press(button(EN["messages.send"]));
    await open(B);
    expect(left()).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(left()).toBeNull();
    expect(nav.refresh).toBe(1);
  });
  it("keeps an unsent text per conversation", async () => {
    thread(A, { channel: "sms" });
    thread(B, { channel: "sms" });
    await show();
    await open(A);
    await type("Half a text for Mira");
    await open(B);
    expect(area().value).toBe("");
    await open(A);
    expect(area().value).toBe("Half a text for Mira");
  });
  it("Undo of a text after its thread was left puts the words back, also when the thread is open again", async () => {
    thread(A, { channel: "sms" });
    await show();
    await open(A);
    await type("Sent too early");
    await press(q("texts-send"));
    await open(B);
    await open(A);
    expect(area().value).toBe(""); // it is on its way: not offered twice
    await undo();
    expect(area().value).toBe("Sent too early");
  });
  it("a text whose answer comes after the thread was left is said to be on its way, and is no draft any more", async () => {
    thread(A, { channel: "sms" });
    let reply: (r: Response) => void = () => {};
    answer = (x) => (x.url.endsWith("messaging/messages") ? new Promise((r) => (reply = r)) : undefined);
    await show();
    await open(A);
    await type("On its way");
    await press(q("texts-send"));
    await open(B);
    await act(async () => reply(json(202, { message_id: "x", conversation_id: A })));
    expect(left()!.textContent).toContain("is on its way");
    await open(A);
    expect(area().value).toBe("");
  });
  it("a message refused after its thread was left says so, and its words are kept", async () => {
    thread(A, { channel: "sms" });
    let reply: (r: Response) => void = () => {};
    answer = (x) => (x.url.endsWith("messaging/messages") ? new Promise((r) => (reply = r)) : undefined);
    await show();
    await open(A);
    await type("Not accepted");
    await press(q("texts-send"));
    await open(B);
    await act(async () => reply(json(409, { detail: "template_required" })));
    expect(left()!.textContent).toContain("could not be sent");
    await press(button(EN["inbox.left.open"]));
    expect(area().value).toBe("Not accepted");
    expect(left()).toBeNull();
  });
  it("the last words of an e-mail are saved before its conversation is read again", async () => {
    let saved: (r: Response) => void = () => {};
    answer = (x) => (x.method === "PUT" ? new Promise((r) => (saved = r)) : undefined);
    await show();
    await open(A);
    await type("The last words");
    await open(B);
    await open(A);
    expect(reads().filter((u) => u.includes(A))).toHaveLength(1); // the save has not ended
    thread(A, { messages: [message({}), message({ message_id: "d", status: "draft_autosaved", direction: "out", text: "The last words" })] });
    await act(async () => saved(json(200, {})));
    expect(area().value).toBe("The last words");
  });
  it("a save that has begun already is waited for too", async () => {
    vi.useFakeTimers();
    let saved: (r: Response) => void = () => {};
    answer = (x) => (x.method === "PUT" ? new Promise((r) => (saved = r)) : undefined);
    await show();
    await open(A);
    await type("Typed, then a pause");
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(calls.filter((x) => x.method === "PUT")).toHaveLength(1);
    await open(B);
    await open(A);
    expect(reads().filter((u) => u.includes(A))).toHaveLength(1);
    await act(async () => saved(json(200, {})));
    expect(reads().filter((u) => u.includes(A))).toHaveLength(2);
  });
  it("a save that does not end offers Retry instead of the older words", async () => {
    vi.useFakeTimers();
    answer = (x) => (x.method === "PUT" ? new Promise(() => {}) : undefined);
    await show();
    await open(A);
    await type("Slow line");
    await open(B);
    await open(A);
    await act(async () => vi.advanceTimersByTimeAsync(DRAFT_WAIT_MS));
    expect(q("inbox-thread-error")).not.toBeNull();
    expect(reads().filter((u) => u.includes(A))).toHaveLength(1);
  });
  it("says so when the last words did not get through after their conversation was left", async () => {
    answer = (x) => (x.method === "PUT" ? json(503, { detail: "unavailable" }) : undefined);
    await show();
    await open(A);
    await type("Written in a tunnel");
    await open(B);
    expect(left()!.textContent).toContain("was not saved or sent");
    expect(left()!.textContent).toContain(EN["inbox.left.open"]);
  });
  it("a save that failed while the conversation was open is tried again when it is left", async () => {
    vi.useFakeTimers();
    let down = true;
    answer = (x) => (down && x.method === "PUT" ? json(503, { detail: "unavailable" }) : undefined);
    await show();
    await open(A);
    await type("Second try");
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    down = false;
    await open(B);
    expect(calls.filter((x) => x.method === "PUT").map((x) => x.body?.body)).toEqual(["Second try", "Second try"]);
    expect(left()).toBeNull();
  });
  it("a late failure of an older save says nothing about a message that has gone", async () => {
    vi.useFakeTimers();
    let saved: (r: Response) => void = () => {};
    answer = (x) => (x.method === "PUT" ? new Promise((r) => (saved = r)) : undefined);
    await show();
    await open(A);
    await type("Gone already");
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    await press(button(EN["messages.send"]));
    await open(B);
    await act(async () => saved(json(504, { detail: "timeout" })));
    expect(left()!.textContent).toContain("is on its way");
  });
  it("a Send whose answer was lost says that the message is on its way when the API has it", async () => {
    let reply: (r: Response) => void = () => {};
    answer = (x) => {
      if (x.method === "PUT") return json(409, { detail: "not_a_draft" });
      return x.method === "POST" && x.url === "/bff/messages" ? new Promise((r) => (reply = r)) : undefined;
    };
    await show();
    await open(A);
    await type("It went");
    await press(button(EN["messages.send"]));
    await open(B);
    await act(async () => reply(json(504, { detail: "timeout" })));
    expect(left()!.textContent).toContain("is on its way");
  });
  it("a text whose Send is pressed twice goes once", async () => {
    thread(A, { channel: "sms" });
    answer = (x) => (x.url.endsWith("messaging/messages") ? new Promise(() => {}) : undefined);
    await show();
    await open(A);
    await type("Once");
    await act(async () => {
      const send = q("texts-send") as HTMLButtonElement;
      send.click();
      send.click();
    });
    expect(posts("messaging/messages")).toHaveLength(1);
    expect((q("texts-send") as HTMLButtonElement).disabled).toBe(true);
  });
  it("an e-mail on its way when its conversation is opened again is not a draft there", async () => {
    let reply: (r: Response) => void = () => {};
    answer = (x) => (x.method === "POST" && x.url === "/bff/messages" ? new Promise((r) => (reply = r)) : undefined);
    await show();
    await open(A);
    await type("On its way");
    await press(button(EN["messages.send"]));
    await open(B);
    await open(A);
    expect(area()).toBeNull(); // nothing to type in until it is known what became of the message
    await act(async () => reply(json(202, { conversation_id: A })));
    expect(area().value).toBe("");
    expect(left()!.textContent).toContain("is on its way");
  });
  it("an e-mail refused after its conversation was opened again is there with all its words", async () => {
    let reply: (r: Response) => void = () => {};
    answer = (x) => {
      if (x.method === "PUT") thread(A, { messages: [message({}), message({ message_id: "d", status: "draft_autosaved", direction: "out", text: String(x.body?.body) })] });
      return x.method === "POST" && x.url === "/bff/messages" ? new Promise((r) => (reply = r)) : undefined;
    };
    await show();
    await open(A);
    await type("Every last word");
    await press(button(EN["messages.send"]));
    await open(B);
    await open(A);
    await act(async () => reply(json(409, { detail: "mailbox_not_connected" })));
    expect(area().value).toBe("Every last word");
    expect(left()!.textContent).toContain("could not be sent");
  });
  it("a second draft of the conversation is offered, and switching keeps both", async () => {
    const draft = (id: string, text: string) => message({ message_id: id, status: "draft_autosaved", direction: "out", text });
    thread(A, { messages: [message({}), draft("d1", "First"), draft("d2", "Second")] });
    await show();
    await open(A);
    expect(area().value).toBe("First");
    await type("First, longer");
    await press(q("messages-other-draft")!.querySelector("button"));
    expect(area().value).toBe("Second");
    expect(calls.find((x) => x.method === "PUT")).toMatchObject({ url: "/bff/messages/drafts/d1", body: { body: "First, longer" } });
    await press(q("messages-other-draft")!.querySelector("button"));
    expect(area().value).toBe("First, longer");
    await press(button(EN["messages.discard"]));
    await press(q("messages-other-draft")!.querySelector("button"));
    expect(area().value).toBe("Second");
    expect(q("messages-other-draft")).toBeNull(); // the discarded one is gone
  });
  it("Undo that did not get through can be pressed again", async () => {
    let down = true;
    answer = (x) => (down && x.url.endsWith("/undo") ? json(503, { detail: "unavailable" }) : undefined);
    await show();
    await open(A);
    await type("Stop this one");
    await press(button(EN["messages.send"]));
    await open(B);
    await undo();
    expect(left()!.textContent).toContain("Try again now");
    down = false;
    await undo();
    expect(left()!.textContent).toContain("was not sent");
  });
  it("a text whose Send has no answer is not offered a second time by the Undo of an earlier one", () => {
    const first = { draftId: "1", body: "First", templateSid: "", values: {} };
    const second = { draftId: "2", body: "Second", templateSid: "", values: {} };
    keepTextDraft(A, second);
    sendingTextDraft(A, second);
    restoreTextDraft(A, first);
    expect(readTextDraft(A)).toEqual(first);
    answeredTextDraft(A, second, false); // refused: its words come back too
    expect(readTextDraft(A)!.body).toBe("Second\n\nFirst");
  });
  it("says so when an undone text and a template chosen since cannot both be kept", () => {
    const text = { draftId: "1", body: "Words", templateSid: "", values: {} };
    const template = { draftId: "2", body: "", templateSid: "HX1", values: { "1": "Mira" } };
    keepTextDraft(A, template);
    expect(restoreTextDraft(A, text)).toBe(false);
    expect(readTextDraft(A)).toEqual(text); // a template can be picked again, words cannot
    expect(restoreTextDraft(A, template)).toBe(false);
    expect(readTextDraft(A)).toEqual(text);
    expect(restoreTextDraft(A, { ...text, body: "Before" })).toBe(true);
    expect(readTextDraft(A)!.body).toBe("Before\n\nWords");
  });
  it("a reply box that could not be read says so and is read again on Retry", async () => {
    thread(A, { channel: "sms" });
    let down = true;
    answer = (x) => (down && x.url.includes("messaging/compose") ? json(503, { detail: "unavailable" }) : undefined);
    await show();
    await open(A);
    expect(q("texts-compose-error")!.textContent).toContain("the reply box");
    down = false;
    await press(q("texts-compose-error")!.querySelector("button"));
    expect(q("texts-compose-error")).toBeNull();
    expect(area()).not.toBeNull();
  });
  it("a message sent again after Undo is on its way again, with its Undo, under the same id", async () => {
    await show();
    await open(A);
    await type("Sent too early");
    await press(button(EN["messages.send"]));
    await open(B);
    await undo();
    const id = String(posts("/bff/messages")[0].body!.message_id);
    thread(A, { messages: [message({}), message({ message_id: id, status: "draft_autosaved", direction: "out", subject: "Re: Our lake trip", text: "Sent too early" })] });
    await open(A); // from its row in the list, not from the line
    expect(left()).toBeNull();
    await type("Now it is right");
    vi.useFakeTimers();
    await press(button(EN["messages.send"]));
    await open(B);
    expect(posts("/bff/messages").filter((x) => x.body?.message_id === id)).toHaveLength(2);
    expect(left()!.textContent).toContain("is on its way");
    expect(q(`inbox-left-${id}-undo`)).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(left()).toBeNull();
  });
  it("a refused text opened from the list and sent again is on its way, with its Undo", async () => {
    thread(A, { channel: "sms" });
    let reply: (r: Response) => void = () => {};
    answer = (x) => (x.url.endsWith("messaging/messages") ? new Promise((r) => (reply = r)) : undefined);
    await show();
    await open(A);
    await type("Not accepted");
    await press(q("texts-send"));
    await open(B);
    await act(async () => reply(json(409, { detail: "template_required" })));
    await open(A);
    expect(left()).toBeNull();
    answer = () => undefined;
    await press(q("texts-send"));
    await open(B);
    const [first, second] = posts("messaging/messages").map((x) => x.body!.message_id);
    expect(second).toBe(first);
    expect(left()!.textContent).toContain("is on its way");
    expect(q(`inbox-left-${String(first)}-undo`)).not.toBeNull();
  });
  it("a message undone while its thread is open again: its line goes when it is sent again", async () => {
    thread(A, { channel: "sms" });
    await show();
    await open(A);
    await type("Sent too early");
    await press(q("texts-send"));
    await open(B);
    await open(A);
    await undo();
    expect(left()!.textContent).toContain("was not sent");
    await press(q("texts-send"));
    expect(left()).toBeNull();
    await open(B);
    expect(left()!.textContent).toContain("is on its way");
  });
  it("an Undo that came too late says so until the conversation is opened", async () => {
    answer = (x) => (x.url.endsWith("/undo") ? json(409, { detail: "invented_refusal" }) : undefined);
    await show();
    await open(A);
    await type("Gone");
    await press(button(EN["messages.send"]));
    await open(B);
    await undo();
    expect(left()!.textContent).toContain(EN["mail.error.other"]);
    expect(button(EN["inbox.left.dismiss"])).not.toBeUndefined();
    await open(A);
    expect(left()).toBeNull();
  });
});
