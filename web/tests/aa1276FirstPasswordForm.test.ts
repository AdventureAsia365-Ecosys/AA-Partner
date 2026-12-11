// @vitest-environment jsdom
// AA-1276 (root ADR 0006f amendment A1, S311): the join page's "Choose your password" form. Checks before sending
// (two different fields, too short), posts the two fields as JSON to /join/password once while an answer is pending,
// words the server's refusal (common password, expired one-time sign-in with a way on to sign-in), clears the fields
// after every answer, and on success reloads the invitation page (which then offers "Continue to sign in").
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstPasswordForm } from "@/components/FirstPasswordForm";
import { MESSAGES } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STRONG = ["cobalt", "meadow", "kettle", "drift"].join(" ") + " 17";
const roots: Root[] = [];
let assign: ReturnType<typeof vi.fn>;

beforeEach(() => {
  assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign });
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(FirstPasswordForm, { lang: "en", minLength: 14 }));
  });
  const q = <T extends Element>(id: string) => container.querySelector<T>(`[data-testid=${id}]`);
  return { container, q };
}

/** Types into a React-controlled input (the native setter, then an input event). */
async function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function fillAndSubmit(q: Awaited<ReturnType<typeof mount>>["q"], password: string, repeat = password) {
  await type(q<HTMLInputElement>("join-password-new")!, password);
  await type(q<HTMLInputElement>("join-password-repeat")!, repeat);
  await act(async () => {
    q<HTMLFormElement>("join-password-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("FirstPasswordForm", () => {
  it("refuses two different fields and a short password without sending anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { q } = await mount();
    await fillAndSubmit(q, STRONG, `${STRONG}!`);
    expect(q("join-password-note")!.textContent).toBe(MESSAGES.en["join.firstPassword.mismatch"]);
    await fillAndSubmit(q, "short one");
    expect(q("join-password-note")!.textContent).toBe("The password is too short: use at least 14 characters.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the two fields as JSON and shows the common-password refusal, fields cleared", async () => {
    const fetchMock = vi.fn(async () => Response.json({ detail: "password_common" }, { status: 422 }));
    vi.stubGlobal("fetch", fetchMock);
    const { q } = await mount();
    await fillAndSubmit(q, STRONG);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/join/password");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ password: STRONG, repeat: STRONG });
    expect(q("join-password-note")!.textContent).toBe(MESSAGES.en["password.common"]);
    expect(q<HTMLInputElement>("join-password-new")!.value).toBe("");
    expect(q<HTMLInputElement>("join-password-repeat")!.value).toBe("");
    expect(assign).not.toHaveBeenCalled();
  });

  it("an expired one-time sign-in says so and offers the way on to sign-in", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "temporary_expired" }, { status: 410 })));
    const { q } = await mount();
    await fillAndSubmit(q, STRONG);
    expect(q("join-password-note")!.textContent).toBe(MESSAGES.en["join.firstPassword.expired"]);
    expect(q("join-password-sign-in")!.getAttribute("href")).toBe("/join/sign-in");
  });

  it("on success reloads the invitation page, and sends once while the answer is pending", async () => {
    let answer: (r: Response) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal("fetch", fetchMock);
    const { q } = await mount();
    await fillAndSubmit(q, STRONG);
    expect(q<HTMLButtonElement>("join-password-save")!.disabled).toBe(true);
    await act(async () => {
      q<HTMLFormElement>("join-password-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => answer(Response.json({ ok: true, outcome: "set" })));
    expect(assign).toHaveBeenCalledWith("/join/invite");
  });

  it("a network failure says to try again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    const { q } = await mount();
    await fillAndSubmit(q, STRONG);
    expect(q("join-password-note")!.textContent).toBe(MESSAGES.en["join.firstPassword.unavailable"]);
  });
});
