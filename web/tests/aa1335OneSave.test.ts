// @vitest-environment jsdom
// AA-1335: one Save per section on every settings page. The forms that had several (the online-booking switch and its
// limit; a form's websites and its privacy link) send one request; the payment schedule's default is a pick, then the
// one Save; a tag row reads until its Edit; a draft policy with unsaved edits cannot be published. And the guard: a
// page with unsaved changes asks before it is left. Invented data only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { MESSAGES } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const net = vi.hoisted(() => ({ calls: [] as { method: string; path: string; body: unknown }[], answer: { ok: true, status: 200, data: {} } as Record<string, unknown> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/settings/x" }));
vi.mock("@/lib/bffClient", async (original) => ({
  ...(await original<object>()),
  bffSend: async (method: string, path: string, body?: unknown) => {
    net.calls.push({ method, path, body });
    return net.answer;
  },
}));
const { UnsavedGuard, useTouched, useUnsaved } = await import("@/components/settings/UnsavedGuard");
const { SettingsSection } = await import("@/components/settings/SettingsSection");
const { bookingChange, OnlineBookingForm } = await import("@/components/settings/OnlineBookingForm");
const { ScheduleTemplateForm } = await import("@/components/settings/ScheduleTemplateForm");
const { CancellationPoliciesView } = await import("@/components/settings/CancellationPoliciesView");
const { FxRatesForm } = await import("@/components/ledger/FxRatesForm");
const { FormsAdmin } = await import("@/components/pipeline/FormsAdmin");
const { TagsSettings } = await import("@/components/tags/TagsSettings");
const { PricingSettingsForm } = await import("@/components/proposals/PricingSettingsForm");
const { SavedReplies } = await import("@/components/mail/SavedReplies");

const EN = MESSAGES.en;
const roots: Root[] = [];
beforeEach(() => {
  net.calls = [];
  net.answer = { ok: true, status: 200, data: {} };
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});
async function mount(element: React.ReactNode): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(ToastProvider, null, element));
  });
  return container;
}
const q = <T extends Element = HTMLElement>(css: string, from: ParentNode = document) => from.querySelector<T>(css)!;
const button = (text: string, from: ParentNode = document) => [...from.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const click = (el: HTMLElement) => act(async () => el.click());
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("SettingsSection", () => {
  it("has one submit button and its own result line", async () => {
    const box = await mount(createElement(SettingsSection, { title: "Rates", testId: "rates", saveLabel: "Save", busy: false, message: { tone: "danger", text: "No" }, onSave: () => {} } as never));
    expect(box.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    expect(q('[data-testid="rates-save"]')).not.toBeNull();
    expect(q('[role="alert"]').textContent).toBe("No");
  });
});

describe("online booking: the switch and its limit in one save", () => {
  const view = { enabled: false, price_checks_per_minute: 60, price_checks_bounds: { min: 10, max: 120, default: 60 }, page_base: null, forms: [] };

  it("sends both in one PUT, and nothing before Save", async () => {
    const box = await mount(createElement(OnlineBookingForm, { view, lang: "en" }));
    await click(q('[data-testid="online-booking-toggle"]'));
    await type(q('[data-testid="online-booking-ceiling"]'), "90");
    expect(net.calls).toEqual([]);
    expect(box.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    await click(q('[data-testid="online-booking-save"]'));
    expect(net.calls).toEqual([{ method: "PUT", path: "settings/online-booking", body: { enabled: true, price_checks_per_minute: 90 } }]);
  });

  it("sends a number changed back before the page refreshed", async () => {
    await mount(createElement(OnlineBookingForm, { view, lang: "en" }));
    for (const n of [90, 60]) {
      net.calls = [];
      await type(q('[data-testid="online-booking-ceiling"]'), String(n));
      await click(q('[data-testid="online-booking-save"]'));
      expect(net.calls).toEqual([{ method: "PUT", path: "settings/online-booking", body: { price_checks_per_minute: n } }]);
    }
  });

  it("sends a switch turned back before the page refreshed", async () => {
    await mount(createElement(OnlineBookingForm, { view, lang: "en" }));
    for (const enabled of [true, false]) {
      net.calls = [];
      await click(q('[data-testid="online-booking-toggle"]'));
      await click(q('[data-testid="online-booking-save"]'));
      expect(net.calls).toEqual([{ method: "PUT", path: "settings/online-booking", body: { enabled } }]);
    }
  });

  it("sends only what changed; a kept number outside a narrowed range does not block the switch", () => {
    const old = { ...view, price_checks_per_minute: 300 };
    expect(bookingChange(old, true, "300", view.price_checks_bounds)).toEqual({ enabled: true });
    expect(bookingChange(old, false, "300", view.price_checks_bounds)).toEqual({});
    expect(bookingChange(old, false, "200", view.price_checks_bounds)).toBeNull();
    expect(bookingChange(old, false, "", view.price_checks_bounds)).toBeNull();
  });
});

describe("an inquiry form: websites, privacy link and owner in one save", () => {
  const FORM = {
    intake_form_id: "00000000-0000-4000-8000-0000000000f1", public_key: "k".repeat(22), label: "Website", allowed_origins: ["https://www.agency.example"],
    default_owner_member_id: null, lead_source: "website_form", privacy_notice_url: null, status: "active" as const, created_at: "2026-11-01T00:00:00Z",
  };

  it("sends one PATCH; unchanged websites stay out of it", async () => {
    const box = await mount(createElement(FormsAdmin, { forms: [FORM], clientHosts: [], isOwner: true, lang: "en" }));
    expect(box.querySelectorAll('[data-testid="forms-save"]')).toHaveLength(1);
    await type(q('[data-testid="forms-origins"]'), "https://www.agency.example\nhttps://shop.agency.example");
    await click(q('[data-testid="forms-save"]'));
    expect(net.calls).toEqual([
      { method: "PATCH", path: `intake-forms/${FORM.intake_form_id}`, body: { allowed_origins: ["https://www.agency.example", "https://shop.agency.example"], privacy_notice_url: null } },
    ]);
    net.calls = [];
    await type(q('[data-testid="forms-origins"]'), "https://www.agency.example");
    await click(q('[data-testid="forms-save"]'));
    // back to one website before the page refreshed: the second one is saved, so the change goes out
    expect(net.calls[0].body).toEqual({ allowed_origins: ["https://www.agency.example"], privacy_notice_url: null });
    net.calls = [];
    await click(q('[data-testid="forms-save"]'));
    expect(net.calls[0].body).toEqual({ privacy_notice_url: null });
  });
});

describe("the owner of an inquiry form", () => {
  const member = (id: string) => ({ member_id: id, role: "agent", status: "active", email: null, joined_at: null, open_trips: 0, is_me: false });
  const props = (stored: string | null) => ({
    forms: [{ intake_form_id: "f1", public_key: "k".repeat(22), label: "Website", allowed_origins: [], default_owner_member_id: stored, lead_source: "website_form", privacy_notice_url: null, status: "active", created_at: "2026-11-01T00:00:00Z" }],
    clientHosts: [], isOwner: true, lang: "en", team: [member("m1"), member("m2")],
  }) as never;
  const pick = (value: string) => act(async () => {
    const el = q<HTMLSelectElement>('[data-testid="forms-owner"]');
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const saved = async () => {
    net.calls = [];
    await click(q('[data-testid="forms-save"]'));
    return net.calls[0].body;
  };

  it("is sent when changed back before the page refreshed, and left out when unchanged", async () => {
    await mount(createElement(FormsAdmin, props("m1")));
    expect(await saved()).toEqual({ privacy_notice_url: null });
    await pick("m2");
    expect(await saved()).toEqual({ privacy_notice_url: null, default_owner_member_id: "m2" });
    await pick("m1");
    expect(await saved()).toEqual({ privacy_notice_url: null, default_owner_member_id: "m1" });
  });

  it("is sent when a colleague stored another one since: the save keeps what the screen shows", async () => {
    await mount(createElement(FormsAdmin, props("m1")));
    await act(async () => roots.at(-1)!.render(createElement(ToastProvider, null, createElement(FormsAdmin, props("m2")))));
    expect(q<HTMLSelectElement>('[data-testid="forms-owner"]').value).toBe("m1");
    expect(await saved()).toEqual({ privacy_notice_url: null, default_owner_member_id: "m1" });
  });
});

describe("the payment schedule", () => {
  const AA = [{ kind: "deposit" as const, percent: "30", due: { basis: "on_accept" as const, days: null } }, { kind: "balance" as const, percent: null, due: { basis: "before_departure" as const, days: 30 } }];
  const own = [{ ...AA[0], percent: "50" }, AA[1]] as unknown as (typeof AA);

  it("the AA default is a pick; the one Save clears the template", async () => {
    net.answer = { ok: true, status: 200, data: { template: AA, is_default: true, aa_default: AA } };
    const box = await mount(createElement(ScheduleTemplateForm, { view: { template: own, is_default: false, aa_default: AA } as never, lang: "en" }));
    expect(box.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    await click(button(EN["schedule.settings.useDefault"]));
    expect(net.calls).toEqual([]);
    expect(box.textContent).toContain(EN["schedule.settings.defaultPicked"]);
    await click(q('[data-testid="schedule-template-save"]'));
    expect(net.calls).toEqual([{ method: "PUT", path: "settings/payment-schedule", body: { template: null } }]);
  });
});

describe("tags", () => {
  const tag = (id: string, name: string) => ({ tag_id: id, kind: "agency" as const, applies_to: "client" as const, code: id, name, tone: "info" as const, archived: false, uses: 0 });

  it("opens one editor at a time, so the page has one Save", async () => {
    const view = { tags: [tag("t1", "Repeat"), tag("t2", "Walker")], tones: ["info"], can_manage: true, can_bulk: true };
    net.answer = { ok: true, status: 200, data: view };
    const box = await mount(createElement(TagsSettings, { initial: view as never, lang: "en" }));
    expect(button(EN["tag.settings.save"])).toBeUndefined();
    await click(button(EN["tag.settings.edit"]));
    expect(box.querySelectorAll('[data-testid="tag-editor"]')).toHaveLength(1);
    expect(button(EN["tag.settings.edit"]).disabled).toBe(true);
    await type(q('[data-testid="tag-editor"] input'), "Regular");
    await click(button(EN["tag.settings.save"]));
    expect(net.calls[0]).toEqual({ method: "PATCH", path: "tags/t1", body: { name: "Regular", tone: "info" } });
    expect(box.querySelector('[data-testid="tag-editor"]')).toBeNull();
  });
});

describe("the cancellation policy", () => {
  it("cannot be published over unsaved edits", async () => {
    const tiers = [{ days_before_min: 0, charge_pct: "100", min_charge_amount: null }];
    const policy = { policy_id: "p1", name: "Standard", currency: "USD", version: 1, status: "draft", is_default: false, tiers, text: null, replaces_policy_id: null, updated_at: "2026-11-01T00:00:00Z" };
    const box = await mount(createElement(CancellationPoliciesView, { view: { policies: [policy], aa_default: { tiers } } as never, lang: "en", locale: "en-GB", isOwner: true }));
    const publish = () => q<HTMLButtonElement>('[data-testid="policy-publish"] button');
    expect(publish().disabled).toBe(false);
    await type(q("form input"), "Standard terms");
    expect(publish().disabled).toBe(true);
    expect(box.textContent).toContain(EN["policy.saveFirst"]);
    await click(button(EN["policy.save"]));
    expect(publish().disabled).toBe(false);
  });
});

describe("a section says what became of its own save", () => {
  it("the age bands' refusal shows in their section, not above the rules", async () => {
    await mount(createElement(PricingSettingsForm, { view: { infant_age_max: 2, child_age_max: 11, discount_owner_limit_pct: "10", rules: [], max_rules: 50 } as never, lang: "en", locale: "en-GB" }));
    await type(q('[data-testid="pricing-bands"] input'), "9");
    await click(q('[data-testid="pricing-bands-save"]'));
    expect(net.calls).toEqual([]);
    expect(q('[data-testid="pricing-bands"] [role="alert"]').textContent).toBe(EN["pricingSettings.error"]);
    expect(q('[data-testid="pricing-rules"] [role="alert"]')).toBeNull();
  });

  it("a refused saved reply keeps what was typed", async () => {
    net.answer = { ok: false, status: 422, detail: "error" };
    await mount(createElement(SavedReplies, { replies: [], role: "agent", lang: "en" }));
    await type(q('input[name="title"]'), "Visa");
    await type(q('textarea[name="body"]'), "We need a passport copy.");
    await click(button(EN["replies.save"]));
    expect(net.calls).toHaveLength(1);
    expect(q<HTMLInputElement>('input[name="title"]').value).toBe("Visa");
  });
});

describe("leaving a page with unsaved changes", () => {
  const WORDS = { title: "Leave?", body: "Unsaved.", leave: "Leave without saving", stay: "Stay" };
  let save: () => void = () => {};
  function Form({ value }: { value: string }) {
    save = useUnsaved(value).markSaved;
    return createElement("p", null, value);
  }
  function Touched() {
    const typed = useTouched();
    return createElement("form", { onChange: typed.onChange }, createElement("input", { name: "x" }));
  }
  const app = (child: React.ReactNode) =>
    createElement(UnsavedGuard, { words: WORDS } as never, createElement("a", { href: "/clients", id: "out" }, "Clients"), createElement("a", { href: "#part", id: "anchor" }, "Part"), createElement("div", null, child));
  const leave = async (id = "out") => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    let passed = false;
    const seen = (e: Event) => {
      passed = !e.defaultPrevented;
      e.preventDefault(); // jsdom does not navigate
    };
    document.addEventListener("click", seen);
    await act(async () => void q(`#${id}`).dispatchEvent(event));
    document.removeEventListener("click", seen);
    return passed;
  };
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  async function mountGuard(child: React.ReactNode) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(app(child)));
    return (next: React.ReactNode) => act(async () => root.render(app(next)));
  }

  it("asks for a link and for closing only while something is unsaved", async () => {
    const render = await mountGuard(createElement(Form, { value: "a" }));
    expect([await leave(), unload()]).toEqual([true, false]);
    await render(createElement(Form, { value: "b" }));
    expect(unload()).toBe(true);
    expect(await leave("anchor")).toBe(true); // the same page
    expect(await leave()).toBe(false);
    expect(document.body.textContent).toContain("Leave?");
    await click(button("Stay"));
    expect(unload()).toBe(true);
    await act(async () => save());
    expect([await leave(), unload()]).toEqual([true, false]);
  });

  const dateField = (name: string) => q(`[name="${name}"]`).parentElement!.querySelector<HTMLInputElement>('input:not([type="hidden"])')!;

  it("asks when only a date was typed", async () => {
    await mountGuard(createElement(ToastProvider, null, createElement(FxRatesForm, { overrides: [], lang: "en", locale: "en-GB" } as never)));
    expect(unload()).toBe(false);
    await type(dateField("rate_date"), "2026-12-01");
    expect(unload()).toBe(true);
    for (const [name, value] of [["quote", "EUR"], ["rate", "0.9"]]) await type(q(`input[name="${name}"]`), value);
    await click(q('[data-testid="payments-overrides-save"]'));
    expect(net.calls).toHaveLength(1);
    expect([dateField("rate_date").value, unload()]).toEqual(["", false]);
  });

  it("keeps a price rule's typed dates, and the question, when another rule is deleted", async () => {
    const rule = { retail_price_rule_id: "r1", name: "Old", kind: "season", product_scope: "all", aa_tour_source_id: null, date_from: "2026-01-01", date_to: "2026-02-01", min_pax: null, days_before: null, adjust_pct: "5", stacking: "add", priority: 0, active: true };
    const view = { infant_age_max: 2, child_age_max: 11, discount_owner_limit_pct: "10", rules: [rule], max_rules: 50 };
    net.answer = { ok: true, status: 200, data: { ...view, rules: [] } };
    await mountGuard(createElement(ToastProvider, null, createElement(PricingSettingsForm, { view, lang: "en", locale: "en-GB" } as never)));
    await type(dateField("date_from"), "2026-12-01");
    expect(unload()).toBe(true);
    await click(button(EN["pricingSettings.deleteRule"]));
    await click(button(EN["pricingSettings.deleteRule"], q('[data-testid="pricing-rule-delete-confirm"]')));
    expect(net.calls.map((c) => c.method)).toEqual(["DELETE"]);
    expect([dateField("date_from").value, unload()]).toEqual(["2026-12-01", true]);
  });

  it("lets the person go once they chose to", async () => {
    const render = await mountGuard(createElement(Form, { value: "a" }));
    await render(createElement(Form, { value: "b" }));
    await leave();
    let went = false;
    const go = (e: Event) => {
      went = true;
      e.preventDefault();
    };
    q("#out").addEventListener("click", go);
    await click(button("Leave without saving"));
    expect(went).toBe(true);
    expect(unload()).toBe(false);
  });

  it("knows an uncontrolled form from its first change, and forgets it when it is gone", async () => {
    const render = await mountGuard(createElement(Touched));
    expect(unload()).toBe(false);
    await type(q('input[name="x"]'), "typed");
    expect(unload()).toBe(true);
    await render(null);
    expect(unload()).toBe(false);
  });
});
