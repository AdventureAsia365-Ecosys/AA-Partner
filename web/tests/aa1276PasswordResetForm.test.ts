// @vitest-environment jsdom
// AA-1276 slice 2 (root ADR 0006f amendment A2): the own "Forgot password" form in each of its states. E-mail stage
// (send once, refusals worded, the same next stage for every address), code stage (the sent line names the address,
// checks before sending, every server refusal worded, an expired code then "Send a new code", passwords cleared after
// a refusal about them and kept after a wrong code, "Use another e-mail address"), the strength meter, and the done
// stage with "Sign in". Invented names only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PasswordResetForm } from "@/components/PasswordResetForm";
import { MESSAGES } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMAIL = "lan@saffron-trails.example";
const STRONG = ["cobalt", "meadow", "kettle", "drift"].join(" ") + " 17";
const SIGN_IN = "/auth/sign-in?next=%2Fjoin%2Faccept";
const en = MESSAGES.en;
const roots: Root[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** A fetch answering in order; records the path and body of every call. */
function answers(list: Array<[number, Record<string, unknown>] | "down">) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const impl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ path: url, body: JSON.parse(String(init?.body)) });
    const next = list.shift();
    if (!next) throw new Error("unexpected call");
    if (next === "down") throw new TypeError("fetch failed");
    return Response.json(next[1], { status: next[0] });
  });
  vi.stubGlobal("fetch", impl);
  return calls;
}

async function mount(lang: "en" | "vi" = "en") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(PasswordResetForm, { lang, minLength: 14, signInHref: SIGN_IN }));
  });
  const q = <T extends Element>(id: string) => container.querySelector<T>(`[data-testid=${id}]`);
  return { container, q };
}

type Q = Awaited<ReturnType<typeof mount>>["q"];

async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

async function toCodeStage(q: Q) {
  await type(q<HTMLInputElement>("reset-email")!, EMAIL);
  await submit(q<HTMLFormElement>("reset-email-form")!);
}

async function fillCode(q: Q, code: string, password: string, repeat = password) {
  await type(q<HTMLInputElement>("reset-code")!, code);
  await type(q<HTMLInputElement>("reset-new")!, password);
  await type(q<HTMLInputElement>("reset-repeat")!, repeat);
  await submit(q<HTMLFormElement>("reset-code-form")!);
}

describe("PasswordResetForm: the e-mail stage", () => {
  it("sends the address once and goes on to the code stage, naming the address", async () => {
    const calls = answers([[200, { ok: true, outcome: "sent" }]]);
    const { q } = await mount();
    expect(q<HTMLButtonElement>("reset-send")!.disabled).toBe(true); // nothing typed yet
    await toCodeStage(q);
    expect(calls).toEqual([{ path: "/auth/forgot/code", body: { email: EMAIL } }]);
    expect(q("reset-code-form")).not.toBeNull();
    expect(q("reset-sent")!.textContent).toBe(en["reset.sent"].replace("{email}", EMAIL));
  });

  it.each([
    [[429, { detail: "try_later" }] as const, "reset.tryLater"],
    [[422, { detail: "email_invalid" }] as const, "reset.emailInvalid"],
    ["down" as const, "reset.unavailable"],
  ])("words a refusal (%j) and stays on the e-mail stage", async (answer, key) => {
    answers([answer as [number, Record<string, unknown>] | "down"]);
    const { q } = await mount();
    await toCodeStage(q);
    expect(q("reset-email-form")).not.toBeNull();
    expect(q("reset-note")!.textContent).toBe(en[key as keyof typeof en]);
  });
});

describe("PasswordResetForm: the code stage", () => {
  it("checks the two fields and the length before sending anything", async () => {
    const calls = answers([[200, { ok: true }]]);
    const { q } = await mount();
    await toCodeStage(q);
    await fillCode(q, "482913", STRONG, `${STRONG}.`);
    expect(q("reset-note")!.textContent).toBe(en["join.firstPassword.mismatch"]);
    await fillCode(q, "482913", "short pass 1");
    expect(q("reset-note")!.textContent).toBe(en["join.firstPassword.short"].replace("{n}", "14"));
    expect(calls).toHaveLength(1); // only the code request
  });

  it("a common password is refused by the server; both password fields are cleared, the code kept", async () => {
    answers([[200, { ok: true }], [422, { detail: "password_common" }]]);
    const { q } = await mount();
    await toCodeStage(q);
    await fillCode(q, "482913", STRONG);
    expect(q("reset-note")!.textContent).toBe(en["password.common"]);
    expect(q<HTMLInputElement>("reset-new")!.value).toBe("");
    expect(q<HTMLInputElement>("reset-repeat")!.value).toBe("");
    expect(q<HTMLInputElement>("reset-code")!.value).toBe("482913");
  });

  it("a wrong code keeps the passwords so only the code is typed again", async () => {
    answers([[200, { ok: true }], [422, { detail: "code_wrong" }]]);
    const { q } = await mount();
    await toCodeStage(q);
    await fillCode(q, "111111", STRONG);
    expect(q("reset-note")!.textContent).toBe(en["reset.codeWrong"]);
    expect(q<HTMLInputElement>("reset-new")!.value).toBe(STRONG);
  });

  it("an expired code says so; Send a new code asks again and says a new one is on its way", async () => {
    const calls = answers([[200, { ok: true }], [422, { detail: "code_expired" }], [200, { ok: true }]]);
    const { q } = await mount();
    await toCodeStage(q);
    await fillCode(q, "482913", STRONG);
    expect(q("reset-note")!.textContent).toBe(en["reset.codeExpired"]);
    await click(q<HTMLButtonElement>("reset-resend")!);
    expect(calls.map((c) => c.path)).toEqual(["/auth/forgot/code", "/auth/forgot/confirm", "/auth/forgot/code"]);
    expect(q("reset-note")).toBeNull();
    expect(q("reset-info")!.textContent).toBe(en["reset.resent"]);
    expect(q<HTMLInputElement>("reset-code")!.value).toBe("");
  });

  it("too many tries and an outage are worded", async () => {
    answers([[200, { ok: true }], [429, { detail: "try_later" }], "down"]);
    const { q } = await mount();
    await toCodeStage(q);
    await fillCode(q, "482913", STRONG);
    expect(q("reset-note")!.textContent).toBe(en["reset.tryLater"]);
    await fillCode(q, "482913", STRONG);
    expect(q("reset-note")!.textContent).toBe(en["reset.unavailable"]);
  });

  it("Use another e-mail address goes back with the fields cleared", async () => {
    answers([[200, { ok: true }]]);
    const { q } = await mount();
    await toCodeStage(q);
    await type(q<HTMLInputElement>("reset-new")!, STRONG);
    await click(q<HTMLButtonElement>("reset-other-address")!);
    expect(q("reset-email-form")).not.toBeNull();
    expect(q<HTMLInputElement>("reset-email")!.value).toBe(EMAIL);
  });

  it("shows the strength meter under the new password", async () => {
    answers([[200, { ok: true }]]);
    const { q } = await mount();
    await toCodeStage(q);
    expect(q("password-strength")).toBeNull();
    await type(q<HTMLInputElement>("reset-new")!, "harbourlantern");
    expect(q("password-strength")!.getAttribute("data-strength")).toBe("fair");
    await type(q<HTMLInputElement>("reset-new")!, STRONG);
    expect(q("password-strength")!.getAttribute("data-strength")).toBe("strong");
    expect(q("password-strength")!.textContent).toContain(en["strength.strong"]);
  });
});

describe("PasswordResetForm: done", () => {
  it("sends the four fields once, clears the passwords and offers Sign in", async () => {
    const calls = answers([[200, { ok: true }], [200, { ok: true, outcome: "reset" }]]);
    const { q } = await mount();
    await toCodeStage(q);
    await fillCode(q, "482913", STRONG);
    expect(calls[1]).toEqual({ path: "/auth/forgot/confirm", body: { email: EMAIL, code: "482913", password: STRONG, repeat: STRONG } });
    expect(q("reset-done")!.textContent).toContain(en["reset.done"]);
    expect(q<HTMLAnchorElement>("reset-sign-in")!.getAttribute("href")).toBe(SIGN_IN);
    expect(q("reset-new")).toBeNull();
  });

  it("speaks Vietnamese", async () => {
    answers([]);
    const { container } = await mount("vi");
    expect(container.textContent).toContain(MESSAGES.vi["reset.intro"]);
  });
});
