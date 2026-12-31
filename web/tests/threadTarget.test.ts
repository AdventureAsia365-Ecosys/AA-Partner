// @vitest-environment jsdom
// AA-1333: the two composers for one conversation (the Inbox pane): each reads and writes that conversation only, and
// opening another one never carries a text, a draft id or a refused message over to the other person.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MailThread } from "@/components/mail/MessagesPanel";
import { TextThread } from "@/components/messaging/TextMessagesPanel";
import { MESSAGES } from "@/lib/i18n";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EN = MESSAGES.en;
const A = "1f0e0d0c-0b0a-4908-8706-050403020100";
const B = "2f0e0d0c-0b0a-4908-8706-050403020100";

type Call = { method: string; url: string; body: Record<string, unknown> | undefined };
let calls: Call[] = [];
let sendAnswer: () => Promise<Response> | Response;
let root: Root;
let c: HTMLElement;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const open = { available: true, reason: null };

beforeEach(() => {
  calls = [];
  sendAnswer = () => json(202, { message_id: "x", conversation_id: A });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      if (call.method === "POST") return sendAnswer();
      if (url.includes("messaging/compose")) {
        return json(200, { traveler_id: "t1", channels: { sms: open, whatsapp: { available: false, reason: "channel_mismatch" } }, templates: [] });
      }
      return json(200, { conversation_id: url.includes(B) ? B : A, trip_id: null, traveler_id: "t1", messages: [] });
    }),
  );
  c = document.createElement("div");
  document.body.appendChild(c);
  root = createRoot(c);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const show = async (el: ReactElement) => {
  await act(async () => root.render(el));
  await act(async () => {});
};
const mail = (conversationId: string) =>
  createElement(MailThread, { target: { conversationId }, savedReplies: [], lang: "en", locale: "en-AU" });
const sms = (conversationId: string) =>
  createElement(TextThread, { target: { conversationId, channel: "sms" }, lang: "en", locale: "en-AU" });
const text = () => c.querySelector("textarea") as HTMLTextAreaElement;
const button = (label: string) =>
  Array.from(c.querySelectorAll("button")).find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(text(), value);
    text().dispatchEvent(new Event("input", { bubbles: true }));
  });
const click = (el: HTMLElement) => act(async () => el.click());
const sends = () => calls.filter((x) => x.method === "POST");
const saves = () => calls.filter((x) => x.method === "PUT");

describe("the e-mail composer of one conversation", () => {
  it("saves the text left behind in its own thread and writes the next one to the next person", async () => {
    await show(mail(A));
    await type("For the first client only");
    await show(mail(B));
    expect(text().value).toBe("");
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ conversation_id: A, body: "For the first client only" });
    await type("For the second client");
    await click(button(EN["messages.send"]));
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ url: "/bff/messages", body: { conversation_id: B, body: "For the second client" } });
    expect(sends()[0].body).not.toHaveProperty("trip_id");
    expect(saves()[0].url).not.toContain(String(sends()[0].body!.message_id));
    expect(calls.filter((x) => x.method === "GET").map((x) => x.url)).toEqual([A, B].map((id) => `/bff/conversations/${id}/messages`));
  });

  it("a message refused after its thread was left is kept as that thread's draft", async () => {
    let refuse: (r: Response) => void = () => {};
    sendAnswer = () => new Promise((r) => (refuse = r));
    await show(mail(A));
    await type("For the first client only");
    await click(button(EN["messages.send"]));
    await show(mail(B));
    await act(async () => refuse(json(409, { detail: "mailbox_not_connected" })));
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ conversation_id: A, body: "For the first client only" });
    expect(saves()[0].url).toContain(String(sends()[0].body!.message_id));
    expect(text().value).toBe("");
    expect(c.querySelector('[data-testid="messages-notice"]')).toBeNull();
  });

  it("a message refused while its thread is open is still saved when the thread is left", async () => {
    sendAnswer = () => json(409, { detail: "mailbox_not_connected" });
    await show(mail(A));
    await type("For the first client only");
    await click(button(EN["messages.send"]));
    expect(text().value).toBe("For the first client only");
    expect(saves()).toHaveLength(0);
    await show(mail(B));
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ conversation_id: A, body: "For the first client only" });
    expect(text().value).toBe("");
  });
});

describe("the text composer of one conversation", () => {
  it("asks for that conversation, has no channel tabs, and starts empty for the next person", async () => {
    await show(sms(A));
    expect(calls.map((x) => x.url)).toContain(`/bff/messaging/compose?conversation_id=${A}`);
    expect(c.querySelector('[data-testid="texts-channel"]')).toBeNull();
    await type("For the first client only");
    await show(sms(B));
    expect(text().value).toBe("");
    await type("For the second client");
    await click(button(EN["msg.send"]));
    expect(sends()).toHaveLength(1);
    expect(sends()[0]).toMatchObject({ url: "/bff/messaging/messages", body: { conversation_id: B, body: "For the second client" } });
    expect(sends()[0].body).not.toHaveProperty("channel");
  });
});
