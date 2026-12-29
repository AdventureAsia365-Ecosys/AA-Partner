// @vitest-environment jsdom
// AA-1486: the agency's logo and introduction on the Trip planner page (CRM and Content studio share the view). Each is
// its own form: the colours never send them, each refusal shows its own sentence, and a removal waits for its undo
// toast. The limits are what CIS sent; an older CIS sends none. Invented names only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import type { BffResult } from "@/lib/bffClient";
import { fmt, MESSAGES, type MessageKey } from "@/lib/i18n";
import {
  introLength, introToSend, logoFileProblem, type PlannerLogo, type PlannerPage, refusalKey, type TripPlannerModule,
} from "@/lib/tripPlannerModule";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { TripPlannerModuleView } = await import("@/components/settings/TripPlannerModuleView");

const en = MESSAGES.en;
const LIMITS = { logo_max_kb: 2, logo_max_side_px: 900, intro_max_chars: 20 };
const LOGO: PlannerLogo = { url: "https://photos.example.invalid/agency-logos/a-logo.webp?v=1", width: 480, height: 160 };
const NEW_LOGO: PlannerLogo = { ...LOGO, url: "https://photos.example.invalid/agency-logos/a-logo.webp?v=2" };
const OLD_CIS: TripPlannerModule = {
  active: true,
  in_service: true,
  planner: { url: "https://planner.example.invalid/quillmoor-tours/plan", domains: [], launcher: true },
  domains: [],
  crm_core: false,
  lead_route: { lead_channel: "none", lead_webhook_url: null, lead_email: null, effective_channel: "none", updated_at: null },
  theme: {},
  locale: "en",
  ai_sessions_monthly: 300,
};
const SITE: TripPlannerModule = { ...OLD_CIS, intro_text: null, logo: LOGO, limits: LIMITS };

type Call = { method: string; path: string; body?: unknown };
const roots: Root[] = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

async function mount(module: TripPlannerModule, reply: (c: Call) => BffResult<unknown>, owner = true) {
  const calls: Call[] = [];
  const refreshed = vi.fn();
  const send = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return reply({ method, path, body });
  };
  const page: PlannerPage = { module, usage: null, webhook_key: null };
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  roots.push(root);
  const render = (now: PlannerPage) => act(async () => {
    root.render(createElement(ToastProvider, null, createElement(TripPlannerModuleView, {
      page: now, leads: null, owner, lang: "en", locale: "en-GB", send: send as never, onRefresh: refreshed })));
  });
  await render(page);
  const refresh = (next: TripPlannerModule) => render({ ...page, module: next });
  const q = <T extends HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
  const text = (id: string) => q(id)?.textContent ?? null;
  const click = (id: string) => act(async () => { q(id)!.click(); });
  const choose = async (file: File) => {
    const input = q<HTMLInputElement>("tp-logo-file")!;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); await vi.advanceTimersByTimeAsync(0); });
  };
  const type = (value: string) => act(async () => {
    const area = q<HTMLTextAreaElement>("tp-intro-text")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const undo = () => act(async () => {
    [...document.querySelectorAll("button")].find((b) => b.textContent === en["confirm.undo"])!.click();
  });
  return { calls, refreshed, refresh, q, text, click, choose, type, undo };
}

const ok = (over: Partial<TripPlannerModule>) => (): BffResult<unknown> => ({ ok: true, data: { module: { ...SITE, ...over } } });
const refuse = (detail: string) => (): BffResult<unknown> => ({ ok: false, status: 422, detail });
const picture = (bytes = 3) => new File([new Uint8Array(bytes)], "mark.png", { type: "image/png" });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("the start page's logo", () => {
  it("sends the file as base64, shows the logo CIS answered and refreshes the page", async () => {
    const v = await mount({ ...SITE, logo: null }, ok({ logo: NEW_LOGO }));
    expect(v.text("tp-logo-none")).toBe(en["tp.logo.none"]);
    expect(v.q("tp-logo-remove")).toBeNull();
    expect(v.text("tp-logo-choose")).toBe(en["tp.logo.choose"]);
    await v.choose(picture());
    expect(v.calls).toEqual([{ method: "PUT", path: "trip-planner/logo", body: { image_base64: "AAAA" } }]);
    expect(v.q("tp-logo-image")?.getAttribute("src")).toBe(NEW_LOGO.url);
    expect(v.text("tp-logo-message")).toBe(en["tp.look.saved"]);
    expect(v.text("tp-logo-choose")).toBe(en["tp.logo.replace"]);
    expect(v.refreshed).toHaveBeenCalledTimes(1);
  });

  it("names the limits CIS sent and refuses a larger file without sending it", async () => {
    const v = await mount(SITE, ok({}));
    expect(v.q("tp-logo")?.parentElement?.textContent).toContain(fmt(en["tp.logo.hint"], { kb: 2, side: 900 }));
    await v.choose(picture(2 * 1024 + 1));
    expect(v.calls).toEqual([]);
    expect(v.text("tp-logo-message")).toBe(en["tp.err.logo_too_large"]);
    expect(logoFileProblem({ size: 2048 }, LIMITS)).toBeNull();
    expect(logoFileProblem({ size: 0 }, LIMITS)).toBe("tp.err.logo_unreadable");
  });

  it("keeps the old logo and says why when CIS refuses; the introduction shows nothing", async () => {
    const v = await mount(SITE, refuse("logo_type_not_allowed"));
    await v.choose(picture());
    expect(v.text("tp-logo-message")).toBe(en["tp.err.logo_type_not_allowed"]);
    expect(v.q("tp-logo-image")?.getAttribute("src")).toBe(LOGO.url);
    expect(v.q("tp-intro-message")).toBeNull();
    expect(v.q("tp-look-message")).toBeNull();
    expect(v.refreshed).not.toHaveBeenCalled();
  });

  it("removes it when the undo toast closes, and not when Undo is pressed", async () => {
    const v = await mount(SITE, ok({ logo: null }));
    await v.click("tp-logo-remove");
    expect(v.q("tp-logo-image")).toBeNull();
    expect(v.calls).toEqual([]);
    await v.undo();
    await wait(10_000);
    expect(v.calls).toEqual([]);
    expect(v.q("tp-logo-image")).not.toBeNull();

    await v.click("tp-logo-remove");
    await wait(10_000);
    expect(v.calls).toEqual([{ method: "DELETE", path: "trip-planner/logo", body: undefined }]);
    expect(v.q("tp-logo-image")).toBeNull();
    expect(v.refreshed).toHaveBeenCalledTimes(1);
  });

  it("never removes a logo uploaded while the undo toast is open", async () => {
    const v = await mount(SITE, ok({ logo: NEW_LOGO }));
    await v.click("tp-logo-remove");
    await v.choose(picture());
    await wait(10_000);
    expect(v.calls.map((c) => c.method)).toEqual(["PUT"]);
    expect(v.q("tp-logo-image")?.getAttribute("src")).toBe(NEW_LOGO.url);
  });

  it("keeps a removed logo away when the page was refreshed while the undo toast was open", async () => {
    const v = await mount(SITE, ok({ logo: null }));
    await v.click("tp-logo-remove");
    await v.refresh({ ...SITE, intro_text: "Saved meanwhile" });
    await wait(10_000);
    expect(v.calls.map((c) => c.method)).toEqual(["DELETE"]);
    expect(v.q("tp-logo-image")).toBeNull();
  });

  it("shows the logo again and says why when the removal is refused", async () => {
    const v = await mount(SITE, refuse("tripplanner_not_active"));
    await v.click("tp-logo-remove");
    await wait(7_000);
    expect(v.q("tp-logo-image")).not.toBeNull();
    expect(document.body.textContent).toContain(en["tp.err.notActive"]);
  });
});

describe("the start page's introduction", () => {
  it("counts like CIS, stops over the limit and saves the text CIS stored", async () => {
    const v = await mount(SITE, ok({ intro_text: "Quiet river trips." }));
    await v.type("x".repeat(21));
    expect(v.text("tp-intro-count")).toBe("21 of 20 characters");
    expect(v.q<HTMLButtonElement>("tp-intro-save")?.disabled).toBe(true);
    expect(v.text("tp-intro")).toContain(en["tp.err.intro_too_long"]);
    await v.type("  Quiet  river trips. ");
    expect(v.text("tp-intro-count")).toBe("18 of 20 characters");
    await v.click("tp-intro-save");
    expect(v.calls).toEqual([{ method: "PUT", path: "trip-planner/intro", body: { intro_text: "Quiet river trips." } }]);
    expect(v.q<HTMLTextAreaElement>("tp-intro-text")?.value).toBe("Quiet river trips.");
    expect(v.text("tp-intro-message")).toBe(en["tp.look.saved"]);
    expect([introLength(" a\n b 🌊 "), introToSend(" \n ")]).toEqual([5, null]);
  });

  it("keeps a refused text and shows the reason in its own form", async () => {
    const v = await mount(SITE, refuse("intro_invalid"));
    await v.type("Hello");
    await v.click("tp-intro-save");
    expect(v.text("tp-intro-message")).toBe(en["tp.err.intro_invalid"]);
    expect(v.q<HTMLTextAreaElement>("tp-intro-text")?.value).toBe("Hello");
    expect(v.q("tp-logo-message")).toBeNull();
  });
});

describe("both, with the rest of the page", () => {
  it("saving the colours sends neither the logo nor the introduction", async () => {
    const v = await mount({ ...SITE, intro_text: "Hello" }, ok({}));
    await act(async () => { v.q("tp-look-save")!.querySelector("button")!.click(); });
    expect(v.calls).toEqual([{ method: "PUT", path: "trip-planner/appearance", body: { theme: {}, locale: "en" } }]);
  });

  it("shows them to an agent without any control to change them", async () => {
    const v = await mount({ ...SITE, intro_text: "Hello" }, ok({}), false);
    expect(v.q("tp-logo-image")).not.toBeNull();
    for (const id of ["tp-logo-choose", "tp-logo-file", "tp-logo-remove", "tp-intro-save"]) expect(v.q(id)).toBeNull();
    expect(v.q<HTMLTextAreaElement>("tp-intro-text")?.disabled).toBe(true);
  });

  it("says not available when CIS sends no limits yet; the rest of the page works", async () => {
    const v = await mount(OLD_CIS, ok({}));
    expect(v.text("tp-brand-unavailable")).toBe(en["tp.brand.unavailable"]);
    expect(v.q("tp-logo")).toBeNull();
    expect(v.q("tp-intro")).toBeNull();
    expect(v.q("tp-look-save")).not.toBeNull();
  });

  it("has its own words for every refusal code, in both languages", () => {
    const codes = ["logo_too_large", "logo_type_not_allowed", "logo_unreadable", "logo_dimensions_too_large",
                   "logo_store_unavailable", "intro_too_long", "intro_invalid"];
    for (const code of codes) {
      const key: MessageKey = refusalKey(code);
      expect(key).toBe(`tp.err.${code}`);
      expect(MESSAGES.en[key]).toBeTruthy();
      expect(MESSAGES.vi[key]).toBeTruthy();
      expect(MESSAGES.vi[key]).not.toBe(MESSAGES.en[key]);
    }
    expect(refusalKey("body_too_large")).toBe("tp.err.logo_too_large");
  });
});
