// @vitest-environment jsdom
// The trip's e-mail composer with two threads: what is written in one thread never goes out in the other. Before, a
// switch kept the subject, the text and the draft id, so Send wrote to the person of the other thread (a supplier's
// thread sits beside the client's). Covers the switch, the save of the text left behind, a slow answer or a slow
// action that ends after the switch, and Undo.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessagesPanel } from "@/components/mail/MessagesPanel";
import { MESSAGES } from "@/lib/i18n";
import { AUTOSAVE_MS, UNDO_MS, type Conversation } from "@/lib/mail";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EN = MESSAGES.en;
const TRIP = "0f0e0d0c-0b0a-4908-8706-050403020100";
const A = "1f0e0d0c-0b0a-4908-8706-050403020100";
const B = "2f0e0d0c-0b0a-4908-8706-050403020100";
const HELD = "3f0e0d0c-0b0a-4908-8706-050403020100";
const DRAFT = "4f0e0d0c-0b0a-4908-8706-050403020100";

type Call = { method: string; url: string; body: Record<string, unknown> | undefined };
let calls: Call[] = [];
let answer: (call: Call) => unknown | Promise<unknown> = () => ({});
const roots: Root[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      return new Response(JSON.stringify(await answer(call)), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const conversation = (id: string, supplier?: string): Conversation =>
  ({
    conversation_id: id,
    trip_id: TRIP,
    traveler_id: supplier ? null : "t1",
    channel: "email",
    last_message_at: "2026-11-01T09:00:00Z",
    message_count: 1,
    held_count: 0,
    last_direction: "in",
    unmatched: false,
    ...(supplier ? { supplier_name: supplier } : {}),
  }) as Conversation;

const message = (id: string, status: string, text: string) => ({
  message_id: id, direction: "out", status, sender_kind: "agency_mailbox", author_member_id: "me", subject: `S ${text}`, text,
  html: null, from: null, to: ["x@example.com"], attachments: [], attachment_notes: [], failure_code: null, imported: false,
  match_method: "compose", occurred_at: "2026-11-01T09:00:00Z", sent_at: null, updated_at: "2026-11-01T09:00:00Z",
}); // prettier-ignore

const thread = (id: string, messages: unknown[] = []) => ({ conversation_id: id, trip_id: TRIP, traveler_id: "t1", messages });
const threads = (over: Record<string, unknown[]> = {}) => (call: Call) => {
  const id = [A, B].find((x) => call.url.includes(`conversations/${x}/messages`));
  return id ? thread(id, over[id] ?? []) : { conversation_id: A };
};

async function mount(): Promise<HTMLElement> {
  const c = document.createElement("div");
  document.body.appendChild(c);
  await act(async () => {
    const root = createRoot(c);
    roots.push(root);
    root.render(
      createElement(MessagesPanel, {
        tripId: TRIP, conversations: [conversation(A), conversation(B, "Lotus Transfers")], savedReplies: [], lang: "en", locale: "en-AU",
      }), // prettier-ignore
    );
  });
  await act(async () => {});
  return c;
}

const text = (c: HTMLElement) => c.querySelector("textarea") as HTMLTextAreaElement;
const subject = (c: HTMLElement) => c.querySelector('[data-testid="messages-composer"] input') as HTMLInputElement;
const button = (c: HTMLElement, label: string) =>
  Array.from(c.querySelectorAll("button")).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const threadButton = (c: HTMLElement, supplier: boolean) =>
  Array.from(c.querySelectorAll("button")).find((b) => / · 1$/.test(b.textContent ?? "") && b.textContent!.includes("Lotus") === supplier)!;

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const click = (el: HTMLElement) => act(async () => el.click());
const sends = () => calls.filter((x) => x.method === "POST" && x.url === "/bff/messages");
const saves = () => calls.filter((x) => x.method === "PUT");

describe("two e-mail threads on one trip", () => {
  it("a switch empties the composer and saves the text left behind in its own thread", async () => {
    answer = threads();
    const c = await mount();
    await type(subject(c), "Your deposit");
    await type(text(c), "For the client only");
    await click(threadButton(c, true));
    expect(text(c).value).toBe("");
    expect(subject(c).value).toBe("");
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ conversation_id: A, subject: "Your deposit", body: "For the client only" });
    await type(text(c), "For the supplier");
    await click(button(c, EN["messages.send"])!);
    expect(sends()).toHaveLength(1);
    expect(sends()[0].body).toMatchObject({ conversation_id: B, body: "For the supplier", subject: "" });
    expect(saves()[0].url).not.toContain(String(sends()[0].body!.message_id)); // a new message, not the client's draft
  });

  it("a switch with nothing written saves nothing, and a draft of the other thread is opened", async () => {
    answer = threads({ [B]: [message(DRAFT, "draft_autosaved", "Half a reply")] });
    const c = await mount();
    await click(threadButton(c, true));
    expect(saves()).toHaveLength(0);
    expect(text(c).value).toBe("Half a reply");
    await click(threadButton(c, false));
    expect(text(c).value).toBe("");
  });

  it("an Edit answered after the switch does not fill the other thread's composer", async () => {
    let release: (v: unknown) => void = () => {};
    const plain = threads({ [A]: [message(HELD, "held_reconnect", "Held for the client")] });
    answer = (call) => (call.url.endsWith("/edit") ? new Promise((r) => (release = r)) : plain(call));
    const c = await mount();
    await click(button(c, EN["messages.edit"])!);
    await click(threadButton(c, true));
    await act(async () => release({}));
    expect(text(c).value).toBe("");
  });

  it("the text of the new thread stays when the Undo time of the old one ends, and Undo still works", async () => {
    answer = threads();
    const c = await mount();
    await type(text(c), "For the client only");
    await click(button(c, EN["messages.send"])!);
    await click(threadButton(c, true));
    expect(button(c, EN["messages.undo"])).toBeTruthy();
    await type(text(c), "For the supplier");
    await act(async () => vi.advanceTimersByTimeAsync(UNDO_MS + 100));
    expect(text(c).value).toBe("For the supplier");
    expect(button(c, EN["messages.undo"])).toBeUndefined();
    expect(saves().every((s) => s.body!.conversation_id === B)).toBe(true);
  });

  it("while a message is being sent the threads cannot be switched", async () => {
    let release: (v: unknown) => void = () => {};
    const plain = threads();
    answer = (call) => (call.url === "/bff/messages" ? new Promise((r) => (release = r)) : plain(call));
    const c = await mount();
    await type(text(c), "For the client only");
    await click(button(c, EN["messages.send"])!);
    expect((threadButton(c, true) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => release({ conversation_id: A }));
    expect((threadButton(c, true) as HTMLButtonElement).disabled).toBe(false);
  });

  it("leaving the page saves the last words", async () => {
    answer = threads();
    const c = await mount();
    await type(text(c), "Written just now");
    expect(saves()).toHaveLength(0);
    act(() => roots.splice(0)[0].unmount());
    await act(async () => vi.advanceTimersByTimeAsync(AUTOSAVE_MS + 100));
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ conversation_id: A, body: "Written just now" });
  });
});
