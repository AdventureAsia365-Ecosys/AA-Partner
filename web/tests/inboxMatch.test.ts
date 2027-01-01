// @vitest-environment jsdom
// AA-1333 / AA-1336: an unmatched conversation in the Inbox pane becomes a new client with a trip, or goes to the trash
// (Delete, Block sender, each with Undo), and the blocked senders. Linking an existing client: inboxPage.test.ts.
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { matchBff } from "@/lib/bff";
import { removalRefusal, tripPrefill, type InboxRow } from "@/lib/inbox";
import { unmatchedKeptDays, type Rule } from "@/lib/lifecycle";
import { A, area, B, c, type Call, calls, CLIENT, EN, json, message, open, posts, press, q, row, server, show, thread, TRIP, unmatched, setUpInbox } from "./inboxHarness";
import { nav } from "./inboxNav";

vi.mock("next/navigation", async () => (await import("./inboxNav")).navigation);
setUpInbox();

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
    server.answer = (x) => {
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
    server.answer = (x) => {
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
    server.answer = (x) => (x.method === "DELETE" ? json(200, { kind: "conversation", id: A, purge_after: "2031-11-25T08:00:00Z" }) : undefined);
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
    server.answer = (x) => (x.url.endsWith("/block-sender") ? json(200, { blocked_sender_id: BLOCK, sender: "mira@guest.example", already_blocked: false, purge_after: "2031-11-25T08:00:00Z" }) : undefined);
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
  it("says so when a newer message came from another address and that one was blocked", async () => {
    server.answer = (x) => (x.url.endsWith("/block-sender") ? json(200, { blocked_sender_id: BLOCK, sender: "other@guest.example", already_blocked: false, purge_after: "2031-11-25T08:00:00Z" }) : undefined);
    await openLost("owner");
    await press(q("inbox-block"));
    await press(Array.from(el("inbox-block-confirm")!.querySelectorAll("button")).find((b) => b.textContent?.trim() === EN["inbox.block"]));
    expect(document.body.textContent).toContain("other@guest.example, so that address is blocked, not mira@guest.example");
  });
  it("Undo keeps a block that was there before, and can be tried again when it did not get through", async () => {
    let down = true;
    server.answer = (x) => {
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
    server.answer = (x) => (x.method === "DELETE" ? json(409, { detail: "legal_hold" }) : undefined);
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
    server.answer = (x) => (x.method === "DELETE" ? new Promise((r) => (reply = r)) : undefined);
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
    server.answer = (x) => (x.method === "GET" && x.url.includes("blocked-senders") ? json(200, { blocked_senders: [{ blocked_sender_id: BLOCK, sender: "ads@offers.example", blocked_at: "2031-10-26T08:00:00Z" }], total: 1 }) : undefined);
    await show({ rows: [lost()], query: { view: "unmatched" }, role: "assistant" });
    expect(q("inbox-blocked")).toBeNull();
    await show({ rows: [lost()], query: { view: "unmatched" } });
    expect(calls).toEqual([]);
    await press(q("inbox-blocked-open"));
    expect(q("inbox-blocked")!.textContent).toContain("ads@offers.example");
    const was = server.answer;
    server.answer = (x) => (x.method === "DELETE" ? json(503, { detail: "down" }) : was(x));
    await press(q(`inbox-unblock-${BLOCK}`));
    expect(q("inbox-blocked")!.textContent).toContain(EN["inbox.unblockFailed"]);
    server.answer = was;
    await press(q(`inbox-unblock-${BLOCK}`));
    expect(sent("DELETE").at(-1)).toBe(`/bff/blocked-senders/${BLOCK}`);
    expect(q("inbox-blocked")!.textContent).toContain(EN["inbox.blockedNone"]);
  });
  it("a list of blocked senders that cannot be read says so, with Retry", async () => {
    server.answer = (x) => (x.url.includes("blocked-senders") ? json(503, { detail: "down" }) : undefined);
    await show({ rows: [], query: { view: "unmatched" } });
    await press(q("inbox-blocked-open"));
    expect(q("inbox-blocked-error")).not.toBeNull();
    expect(q("inbox-blocked")!.textContent).not.toContain(EN["inbox.blockedNone"]);
  });
  it("the list says how long unmatched mail is kept, and nothing while no deletion runs", async () => {
    const rule: Rule = { code: "unmatched_messages", window: "days", amount: 77, mechanism: "moved_to_trash", enforced_by: "crm_lifecycle", setting: null };
    expect(unmatchedKeptDays({ rules: [rule], deletion_dry_run: false, unmatched_sweep: true })).toBe(77);
    expect(unmatchedKeptDays({ rules: [rule], deletion_dry_run: true, unmatched_sweep: true })).toBeNull();
    expect(unmatchedKeptDays({ rules: [], deletion_dry_run: false, unmatched_sweep: true })).toBeNull();
    // the daily run skips the pilot agency; an API that does not say is no promise either
    expect(unmatchedKeptDays({ rules: [rule], deletion_dry_run: false, unmatched_sweep: false })).toBeNull();
    expect(unmatchedKeptDays({ rules: [rule], deletion_dry_run: false })).toBeNull();
    await show({ rows: [lost()], query: { view: "unmatched" }, keptDays: 77 });
    expect(q("inbox-unmatched-note")!.textContent).toContain("77 days");
    await show({ rows: [lost()], query: { view: "unmatched" }, keptDays: null });
    expect(q("inbox-unmatched-note")!.textContent).not.toContain("trash");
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
