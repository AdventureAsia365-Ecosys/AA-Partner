// @vitest-environment jsdom
// AA-704, in the browser: the assistant's button and panel over a mocked /api/assistant (no paid call). Who sees the
// button, every state of the panel in both languages, one question at a time, and that an answer is shown as plain text.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/app/_kit";
import { createLangStore } from "@/app/_kit/core/i18n";
import { REFUSAL_CODES } from "@/lib/assistant/turn";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";
import { AGENCY, closed, refusal, type Answer } from "./assistantHelpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { AssistantAsk } = await import("@/components/assistant/AssistantAsk");
await import("@/components/assistant/AssistantPanel"); // loaded once here, so the first open does not wait for it

const EN = ASSISTANT_MESSAGES.en;
const TRIP = "00000000-0000-4000-8000-0000000704c1";
const PIECE = "00000000-0000-4000-8000-0000000704c2";
const SETUP = { show: true, agency: AGENCY, ai_enabled: true, max_question_chars: 20, turns_left_today: 5, retention_days: 45 };
const Q = "What is overdue?";

const roots: Root[] = [];
const posts: Record<string, unknown>[] = [];
let answers: (Answer | Promise<Response>)[] = [];
let refreshes = 0;

function api(setup: unknown, setupStatus = 200) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/auth/refresh")) {
      refreshes += 1;
      return new Response(null, { status: 200 });
    }
    if (init?.method !== "POST") return Response.json(setup, { status: setupStatus });
    posts.push(JSON.parse(String(init.body)));
    const answer = answers.shift();
    if (answer === "down" || answer === undefined) throw new TypeError("fetch failed");
    return typeof answer === "function" ? answer() : (answer as Response | Promise<Response>);
  }));
}

beforeEach(() => {
  answers = [];
  posts.length = 0;
  refreshes = 0;
  window.history.replaceState(null, "", "/home");
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  document.cookie = "assistant_test_lang=; max-age=0";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const el = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const words = () => document.body.textContent ?? "";
const box = () => el("assistant-question") as HTMLTextAreaElement;
const sendOff = () => el("assistant-send")!.getAttribute("aria-disabled") === "true";
const click = (id: string) => act(async () => el(id)!.click());

async function mount(opts: { area?: "crm" | "studio"; owner?: boolean; lang?: "en" | "vi"; studioOrigin?: string } = {}) {
  const { area = "crm", owner = true, lang = "en", studioOrigin = "" } = opts;
  document.cookie = `assistant_test_lang=${lang}`;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(createElement(I18nProvider, { store: createLangStore({ cookieName: "assistant_test_lang" }), initialLang: lang },
      createElement(AssistantAsk, { area, owner, studioOrigin })));
  });
}

async function openPanel(opts: Parameters<typeof mount>[0] = {}) {
  await mount(opts);
  el("assistant-open")!.focus();
  await click("assistant-open");
  await vi.waitFor(() => expect(el("assistant-panel")).not.toBeNull());
}

function type(text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function askFor(answer: Answer | Promise<Response>, text = Q) {
  answers.push(answer);
  type(text);
  await click("assistant-send");
}

const ok = (over: Record<string, unknown> = {}) => () => Response.json(closed(over));

describe("who sees the button", () => {
  it.each([
    ["switched off, or a person without a CRM role", { show: false }, 200],
    ["an error", { detail: "error" }, 500],
    ["no session", { detail: "session_expired" }, 401],
    ["another shape", { show: true, agency: AGENCY }, 200],
  ])("nothing for %s", async (_, body, status) => {
    api(body, status);
    await mount();
    expect(document.body.textContent).toBe("");
    expect(document.querySelector("button")).toBeNull();
  });

  it("nothing before the answer, and nothing when the network is down", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    await mount();
    expect(document.querySelector("button")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await mount();
    expect(document.querySelector("button")).toBeNull();
  });

  it("asks for its own side and shows a named button", async () => {
    api(SETUP);
    await mount({ area: "studio" });
    expect(vi.mocked(fetch).mock.calls.map((c) => c[0])).toEqual(["/api/assistant?area=studio"]);
    expect(el("assistant-open")!.getAttribute("aria-label")).toBe(EN.open);
  });
});

describe("the question", () => {
  it("opens with the box focused; Escape closes it, gives the focus back and keeps the text", async () => {
    api(SETUP);
    await openPanel();
    expect(el("assistant-notice")!.textContent).toContain("You are asking an AI system.");
    expect(el("assistant-storage")!.textContent).toContain("stored for 45 days");
    expect(document.activeElement).toBe(box());
    type("half a question");
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(el("assistant-panel")).toBeNull();
    expect(document.activeElement).toBe(el("assistant-open"));
    await click("assistant-open");
    expect(box().value).toBe("half a question");
    expect([window.localStorage.length, window.sessionStorage.length]).toEqual([0, 0]);
  });

  it("an example fills the box and sends nothing", async () => {
    api({ ...SETUP, max_question_chars: 500 });
    await openPanel();
    const examples = el("assistant-examples")!.querySelectorAll("button");
    expect(examples).toHaveLength(3);
    await act(async () => examples[0].click());
    expect(box().value).toBe(EN["example.crm.1"]);
    expect(document.activeElement).toBe(box());
    expect(posts).toEqual([]);
  });

  it("sends the question with the trip of the page and the agency of the panel", async () => {
    window.history.replaceState(null, "", `/pipeline/${TRIP}`);
    api(SETUP);
    await openPanel();
    expect(el("assistant-about")!.textContent).toBe(EN.aboutTrip);
    await askFor(ok());
    expect(posts).toEqual([{ question: Q, lang: "en", page: { area: "crm", key: "trip", trip_id: TRIP, piece_id: null }, agency: AGENCY }]);
  });

  it("sends the piece of a studio page", async () => {
    window.history.replaceState(null, "", `/portal/content?piece=${PIECE}`);
    api(SETUP);
    await openPanel({ area: "studio", lang: "vi" });
    expect(el("assistant-about")!.textContent).toBe(ASSISTANT_MESSAGES.vi.aboutPiece);
    await askFor(ok());
    expect(posts[0]).toMatchObject({ lang: "vi", page: { area: "studio", key: "content", trip_id: null, piece_id: PIECE } });
  });

  it("Enter does not send; Ctrl or Cmd + Enter does, but not while a word is being composed", async () => {
    api(SETUP);
    await openPanel();
    answers.push(ok());
    type(Q);
    const press = (init: KeyboardEventInit) => act(async () => { box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); });
    await press({});
    await press({ ctrlKey: true, isComposing: true });
    expect(posts).toEqual([]);
    await press({ metaKey: true });
    expect(posts).toHaveLength(1);
  });

  it("counts as the API does: emoji and Vietnamese at the limit, and never cuts the text", async () => {
    api(SETUP);
    await openPanel();
    expect(sendOff()).toBe(true); // empty
    for (const twenty of ["\u{1F600}".repeat(20), "\u1EBF".repeat(20), "e\u0302\u0301".repeat(20), `  ${"a".repeat(20)}  `]) {
      type(twenty);
      expect([sendOff(), box().value]).toEqual([false, twenty]);
      expect(words()).toContain(EN.count(20, 20));
    }
    const long = "\u1EBF".repeat(21);
    type(long);
    expect([sendOff(), box().value, box().getAttribute("aria-invalid")]).toEqual([true, long, "true"]);
    const note = document.getElementById(box().getAttribute("aria-describedby")!);
    expect(note!.textContent).toBe(EN.overLimit(21, 20, 1));
    await click("assistant-send");
    expect(posts).toEqual([]);
  });

  it("one question at a time, and an answer after closing is dropped", async () => {
    api(SETUP);
    await openPanel();
    let release: (r: Response) => void = () => {};
    await askFor(new Promise<Response>((done) => { release = done; }));
    expect(el("assistant-status")!.textContent).toBe(EN.loading);
    expect([sendOff(), el("assistant-send")!.getAttribute("aria-busy"), box().readOnly]).toEqual([true, "true", true]);
    await click("assistant-send");
    act(() => (el("assistant-form") as HTMLFormElement).requestSubmit());
    expect(posts).toHaveLength(1);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await act(async () => release(Response.json(closed())));
    await click("assistant-open");
    expect(el("assistant-answered")).toBeNull();
    expect([box().value, sendOff()]).toEqual([Q, false]);
  });
});

describe("the answer", () => {
  it("shows the text with its mark, sources and links, and moves the focus to its heading", async () => {
    api(SETUP);
    await openPanel({ studioOrigin: "https://studio.example.test" });
    await askFor(ok({
      text: "First part.\n\nSecond part.",
      ai: { ai_generated: true, generator: "crm-test", generated_at: "2026-01-05T08:00:00Z" },
      sources: [{ kind: "lookup", id: "my_tasks" }, { kind: "help", id: "web/help.en#tasks", title: "Tasks and automations" },
        { kind: "help", id: "docs/guides/x.md#y", title: "CRM guide: Clients" }],
      links: [{ key: "crm.tasks", href: "/tasks" }, { key: "crm.trip", href: `/pipeline/${TRIP}` }, { key: "studio.billing", href: "/portal/account/billing" }],
      unavailable: ["ai_usage", "a_new_tool"],
    }));
    expect(document.activeElement).toBe(el("assistant-result-heading"));
    const text = el("assistant-text")!;
    expect([...text.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["First part.", "Second part."]);
    expect([text.dataset.aiGenerated, text.dataset.aiGenerator, text.dataset.aiGeneratedAt]).toEqual(["true", "crm-test", "2026-01-05T08:00:00Z"]);
    expect(el("assistant-ai-badge")).not.toBeNull();
    expect(el("assistant-ai-notice")!.textContent).toBe("You are asking an AI system. Its answers can be wrong; check them on the page it cites.");
    expect(el("assistant-storage")!.textContent).toContain("stored for 45 days");
    expect(el("assistant-notice")).toBeNull();
    const hrefs = (id: string) => [...el(id)!.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(hrefs("assistant-sources")).toEqual([["Tasks and automations", "/help#using-tasks"]]);
    expect(el("assistant-sources")!.textContent).toContain("CRM guide: Clients");
    expect(el("assistant-sources")!.textContent).toContain(EN["tool.my_tasks"]);
    expect(hrefs("assistant-links")).toEqual([
      ["Tasks", "/tasks"], [EN["link.taskTrip"](1), `/pipeline/${TRIP}`], ["Plan and billing", "https://studio.example.test/portal/account/billing"],
    ]);
    expect(el("assistant-unavailable")!.textContent).toBe(EN.unavailable(`${EN["tool.ai_usage"]}, ${EN["tool.other"]}`));
    expect(box().value).toBe("");
  });

  it("a new question replaces the answer", async () => {
    api(SETUP);
    await openPanel();
    await askFor(ok({ text: "The first answer." }));
    await askFor(ok({ text: "The second answer." }), "And now?");
    expect(words()).toContain("The second answer.");
    expect(words()).not.toContain("The first answer.");
    expect(document.activeElement).toBe(el("assistant-result-heading"));
  });

  it("hostile text stays text and a link leaves the app never", async () => {
    api(SETUP);
    await openPanel();
    const text = '<img src=x onerror="alert(1)"> ![x](https://attacker.example/?q=1) [go](//evil.example) **b** https://evil.example';
    await askFor(ok({
      text,
      sources: [{ kind: "help", id: "web/help.en#../../evil", title: "<b>Title</b>" }],
      links: ["//evil.example", "/\\evil.example", "/\t/evil.example", "https://evil.example", "javascript:alert(1)", "/api/assistant", "/auth/sign-out", 7]
        .map((href) => ({ key: "crm.home", href })),
    }));
    expect(el("assistant-text")!.textContent).toBe(text);
    expect(el("assistant-answered")!.querySelectorAll("img, a, b, strong")).toHaveLength(0);
    expect(words()).toContain("<b>Title</b>");
  });

  it.each(["en", "vi"] as const)("each refusal has its own fixed words and a next step, and no AI mark (%s)", async (lang) => {
    api(SETUP);
    await openPanel({ lang });
    for (const code of REFUSAL_CODES) {
      await askFor(ok({ outcome: "refused", refusal_code: code, text: "Model text." }));
      const shown = el("assistant-refused")!;
      expect(shown.textContent).toContain(ASSISTANT_MESSAGES[lang][`refusal.${code}`]);
      expect(shown.querySelector("[data-ai-generated], [data-ai-notice]")).toBeNull();
      expect(shown.querySelector("a")!.getAttribute("href")).toBe("/help");
      expect(words()).not.toMatch(new RegExp(`Model text|${code}`));
      expect(box().value).toBe(Q); // kept, to put it another way
    }
  });

  it("no answer: says so, with Help", async () => {
    api(SETUP);
    await openPanel();
    await askFor(ok({ outcome: "no_answer", text: null }));
    expect(el("assistant-no-answer")!.textContent).toContain(EN.noAnswer);
    expect(el("assistant-links")!.querySelector("a")!.getAttribute("href")).toBe("/help");
  });
});

describe("no answer because of a problem", () => {
  const CASES: [string, Answer, keyof typeof EN, boolean][] = [
    ["dayCap", refusal(429, "assistant_day_cap", "86000"), "problem.dayCap", true],
    ["monthCap", refusal(429, "assistant_month_cap", "3600"), "problem.monthCap", true],
    ["aiBudget", ok({ outcome: "error", error_code: "budget_exhausted", text: null }), "problem.aiBudget", true],
    ["aiToday", ok({ outcome: "error", error_code: "app_budget_exhausted", text: null }), "problem.aiToday", true],
    ["aiToday", ok({ outcome: "error", error_code: "app_disabled", text: null }), "problem.aiToday", true],
    ["agencyChanged", refusal(409, "agency_changed"), "problem.agencyChanged", true],
    ["tooLong", refusal(422, "question_too_long"), "problem.tooLong", false],
    ["tooLong", refusal(413, "body_too_large"), "problem.tooLong", false],
    ["error", refusal(409, "turn_used"), "problem.error", false],
    ["error", refusal(409, "turn_expired"), "problem.error", false],
    ["error", refusal(504, "api_timeout"), "problem.error", false],
    ["error", refusal(422, "constructor"), "problem.error", false],
    ["error", ok({ outcome: "error", error_code: "plan_unreadable", text: null }), "problem.error", false],
    ["error", ok({ outcome: "refused", refusal_code: "brand_new" }), "problem.error", false],
    ["error", "down", "problem.error", false],
  ];
  it.each(["en", "vi"] as const)("each one in words, never the code, with the text kept (%s)", async (lang) => {
    for (const [problem, answer, key, off] of CASES) {
      api(SETUP);
      await openPanel({ lang });
      await askFor(answer);
      expect(el(`assistant-problem-${problem}`)!.textContent).toContain(ASSISTANT_MESSAGES[lang][key]);
      expect(words()).not.toMatch(/[a-z]+_[a-z]+/);
      expect([problem, box().value, sendOff()]).toEqual([problem, Q, off]);
      for (const r of roots.splice(0)) act(() => r.unmount());
    }
  });

  it("Try again sends the same question once more", async () => {
    api(SETUP);
    await openPanel();
    await askFor("down");
    answers.push(ok());
    await click("assistant-try-again");
    expect(posts.map((p) => p.question)).toEqual([Q, Q]);
    expect(el("assistant-answered")).not.toBeNull();
  });

  it("busy: Send comes back after Retry-After, also when the panel was closed meanwhile", async () => {
    api(SETUP);
    await openPanel();
    vi.useFakeTimers();
    await askFor(refusal(429, "tenant_busy", "7"));
    expect(el("assistant-problem-busy")!.textContent).toBe(EN["problem.busy"]);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await act(async () => { vi.advanceTimersByTime(6_900); });
    await click("assistant-open");
    expect(sendOff()).toBe(true);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect([el("assistant-problem-busy"), box().value, sendOff()]).toEqual([null, Q, false]);
  });

  it("the day's last question used before this page: said at once", async () => {
    api({ ...SETUP, turns_left_today: 0 });
    await openPanel();
    type(Q);
    expect([el("assistant-problem-dayCap") !== null, sendOff()]).toEqual([true, true]);
  });

  it("AI off: the reason and, for the owner, where to turn it on; no question box", async () => {
    api({ ...SETUP, ai_enabled: false });
    await openPanel();
    expect(el("assistant-problem-aiOff")!.textContent).toContain(EN["problem.aiOff"]);
    expect(el("assistant-ai-settings")!.getAttribute("href")).toBe("/settings/ai");
    expect(box()).toBeNull();
    for (const r of roots.splice(0)) act(() => r.unmount());
    api(SETUP);
    await openPanel({ owner: false });
    await askFor(refusal(409, "ai_disabled"));
    expect([el("assistant-ai-settings"), box()]).toEqual([null, null]);
    expect(words()).toContain(EN.askOwner);
  });

  it("Back to another trip closes the panel, keeps the text and asks about the page on screen next", async () => {
    window.history.replaceState(null, "", `/pipeline/${TRIP}`);
    api(SETUP);
    await openPanel();
    type(Q);
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(el("assistant-panel")).not.toBeNull(); // the same page: nothing changes
    window.history.replaceState(null, "", "/home");
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(el("assistant-panel")).toBeNull();
    await click("assistant-open");
    expect(box().value).toBe(Q);
    answers.push(ok());
    await click("assistant-send");
    expect(posts.map((p) => p.page)).toEqual([{ area: "crm", key: "home", trip_id: null, piece_id: null }]);
  });

  it("the page changed without a Back event: Send closes the panel and asks nothing", async () => {
    window.history.replaceState(null, "", `/pipeline/${TRIP}`);
    api(SETUP);
    await openPanel();
    type(Q);
    window.history.replaceState(null, "", "/home");
    await click("assistant-send");
    expect([el("assistant-panel"), posts.length]).toEqual([null, 0]);
  });

  it("the assistant was switched off meanwhile: the panel closes and the button goes", async () => {
    api(SETUP);
    await openPanel();
    await askFor(refusal(403, "assistant_disabled"));
    expect([el("assistant-panel"), el("assistant-open")]).toEqual([null, null]);
  });

  it("an expired sign-in is renewed once and the question sent again", async () => {
    api(SETUP);
    await openPanel();
    answers.push(refusal(401, "session_expired"));
    await askFor(ok());
    expect([refreshes, posts.length]).toEqual([1, 2]);
    expect(el("assistant-answered")).not.toBeNull();
  });

  it("a sign-in that ended: sign in again in a new tab, the text stays", async () => {
    api(SETUP);
    await openPanel();
    answers.push(refusal(401, "session_expired"));
    await askFor(refusal(401, "session_expired"));
    const link = el("assistant-sign-in")!;
    expect([link.getAttribute("href"), link.getAttribute("target"), box().value]).toEqual(["/auth/sign-in?next=%2Fhome", "_blank", Q]);
  });

  it.each(["session_revoked", "invalid_token"])("a 401 that may come after the question was asked (%s) sends nothing again", async (code) => {
    api(SETUP);
    await openPanel();
    await askFor(refusal(401, code));
    expect([refreshes, posts.length]).toEqual([0, 1]);
    expect(el("assistant-problem-signedOut")).not.toBeNull();
  });
});
