// @vitest-environment jsdom
// AA-1238: Settings > Team and Settings > Mailbox on the kit form hook and settings page. One Save for the settings of
// the page (nothing is sent before it, each section sends its own call), errors at their field with the focus on the
// first one, the leave guard, and the actions (invite) on their own buttons. Invented data only.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ToastProvider, useKitForm } from "@/app/_kit";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";
import { MESSAGES } from "@/lib/i18n";
import { smtpErrorField } from "@/lib/mail";
import type { RoleTabsView } from "@/lib/roleTabs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Call = { method: string; path: string; body: unknown };
type Answer = { ok: boolean; status: number; data?: unknown; detail?: string };
const net = vi.hoisted(() => ({ calls: [] as Call[], answer: (() => ({ ok: true, status: 200, data: {} })) as (c: Call) => Answer | Promise<Answer> }));
const ok = () => ({ ok: true, status: 200, data: {} });
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/settings/x" }));
vi.mock("@/lib/bffClient", async (original) => ({
  ...(await original<object>()),
  bffSend: async (method: string, path: string, body?: unknown) => {
    const call = { method, path, body };
    net.calls.push(call);
    return net.answer(call);
  },
}));
const { SettingsPage } = await import("@/components/settings/SettingsPage");
const { TeamAdmin } = await import("@/components/team/TeamAdmin");
const { AaPricesSwitch } = await import("@/components/team/AaPricesSwitch");
const { RoleTabsMatrix } = await import("@/components/team/RoleTabsMatrix");
const { MailboxSettings } = await import("@/components/mail/MailboxSettings");

const EN = MESSAGES.en;
const roots: Root[] = [];
beforeEach(() => {
  net.calls = [];
  net.answer = ok;
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

type UiLang = "en" | "vi";
const wrap = (children: ReactNode, lang: UiLang) =>
  createElement(StudioLang, { lang, locale: "en-GB" } as Parameters<typeof StudioLang>[0],
    createElement(ToastProvider, null, createElement(SettingsPage, { testId: "page", title: "Page" }, children)));
async function mount(children: ReactNode, lang: UiLang = "en"): Promise<(next: ReactNode) => Promise<void>> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (next: ReactNode) => act(async () => root.render(wrap(next, lang)));
  await render(children);
  return render;
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
const at = <T extends HTMLElement = HTMLElement>(id: string) => all(id)[0] as T;
const named = (name: string) => document.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const click = (el: HTMLElement) => act(async () => el.click());
const leave = (el: HTMLElement) => act(async () => el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const enter = (el: HTMLElement) => act(async () => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");

const TABS: RoleTabsView = {
  tabs: ["pipeline", "clients"],
  roles: {
    agent: { tabs: ["pipeline", "clients"], standard: ["pipeline", "clients"], allowed: ["pipeline", "clients"] },
    assistant: { tabs: ["pipeline"], standard: ["pipeline"], allowed: ["pipeline"] },
  },
} as never;
const teamSettings = (on = true) => [
  createElement(AaPricesSwitch, { key: "a", on, lang: "en" }),
  createElement(RoleTabsMatrix, { key: "b", view: TABS, lang: "en" }),
];

describe("Settings > Team: one Save for the page's settings", () => {
  it("shows no Save before a change, one for both sections, and sends one call each, top to bottom", async () => {
    await mount(teamSettings());
    expect(at("kit-settings-footer")).toBeUndefined();
    await click(at("role-tabs-agent-clients"));
    await click(at("aa-prices-setting-on"));
    expect(all("kit-settings-save")).toHaveLength(1);
    expect(net.calls).toEqual([]);
    await click(at("kit-settings-save"));
    expect(net.calls).toEqual([
      { method: "PUT", path: "settings/aa-prices", body: { aa_prices_all_members: false } },
      { method: "PUT", path: "settings/role-tabs", body: { role_tabs: { agent: ["pipeline"] } } },
    ]);
    expect(at("kit-settings-footer")).toBeUndefined();
    expect(at("aa-prices-setting").textContent).toContain(EN["aaPricesSetting.saved"]);
    expect(at("role-tabs-setting").textContent).toContain(EN["roleTabs.saved"]);
  });

  it("sends only the changed section", async () => {
    await mount(teamSettings());
    await click(at("aa-prices-setting-on"));
    await click(at("kit-settings-save"));
    expect(net.calls.map((c) => c.path)).toEqual(["settings/aa-prices"]);
  });

  it("a refused section stays unsaved and says so; the other one is saved", async () => {
    net.answer = (c) => (c.path === "settings/aa-prices" ? { ok: false, status: 502, detail: "error" } : ok());
    await mount(teamSettings());
    await click(at("role-tabs-agent-clients"));
    await click(at("aa-prices-setting-on"));
    await click(at("kit-settings-save"));
    expect(at("aa-prices-setting").querySelector('[role="alert"]')?.textContent).toBe(EN["aaPricesSetting.error"]);
    expect(at("role-tabs-setting").textContent).toContain(EN["roleTabs.saved"]);
    net.calls = [];
    await click(at("kit-settings-save"));
    expect(net.calls.map((c) => c.path)).toEqual(["settings/aa-prices"]);
  });

  it("sends a tab turned back on before the page refreshed", async () => {
    await mount(teamSettings());
    for (const body of [{ role_tabs: { agent: ["pipeline"] } }, { role_tabs: { agent: null } }]) {
      net.calls = [];
      await click(at("role-tabs-agent-clients"));
      await click(at("kit-settings-save"));
      expect(net.calls).toEqual([{ method: "PUT", path: "settings/role-tabs", body }]);
    }
  });

  it("Discard puts the saved values back without a call", async () => {
    await mount(teamSettings());
    await click(at("aa-prices-setting-on"));
    await click(at("kit-settings-discard"));
    expect(at<HTMLInputElement>("aa-prices-setting-on").checked).toBe(true);
    expect(at("kit-settings-footer")).toBeUndefined();
    expect(net.calls).toEqual([]);
  });

  it("a new value from the server reaches an unchanged section", async () => {
    const render = await mount(teamSettings(true));
    await render(teamSettings(false));
    expect(at<HTMLInputElement>("aa-prices-setting-on").checked).toBe(false);
    expect(at("kit-settings-footer")).toBeUndefined();
  });

  it("speaks Vietnamese", async () => {
    await mount(teamSettings(), "vi");
    await click(at("aa-prices-setting-on"));
    expect(at("kit-settings-save").textContent).toBe("Lưu");
    expect(at("kit-settings-footer").textContent).toContain("Bạn có thay đổi chưa lưu");
  });
});

const member = (id: string, me: boolean) => ({ member_id: id, role: me ? "owner" : "agent", status: "active", email: `${id}@example.com`, joined_at: null, open_trips: 0, is_me: me });
const TEAM = { plan: { plan: "crm_team", member_limit: 5, seats_used: 2 }, members: [member("m1", true), member("m2", false)], invitations: [] };
const team = () => createElement(TeamAdmin, { page: TEAM as never, queue: null, lang: "en", locale: "en-GB" });

describe("Settings > Team: the invitation is an action with its own button", () => {
  it("sends the invitation, keeps the role and never shows the page's Save", async () => {
    await mount(team());
    expect(button(EN["team.sendInvite"]).disabled).toBe(true);
    await type(named("email"), " new@example.com ");
    expect(at("kit-settings-footer")).toBeUndefined();
    await click(button(EN["team.sendInvite"]));
    expect(net.calls).toEqual([{ method: "POST", path: "team/invitations", body: { email: "new@example.com", role: "agent" } }]);
    expect(named("email").value).toBe("");
    expect(at("team-message").textContent).toBe(EN["team.invited"]);
  });

  it("a wrong address is said when the field is left, and is not sent", async () => {
    await mount(team());
    await type(named("email"), "nobody");
    expect(named("email").getAttribute("aria-invalid")).toBeNull();
    await leave(named("email"));
    expect(describedBy(named("email"))).toContain(EN["team.error.invalid_email"]);
    await click(button(EN["team.sendInvite"]));
    expect(net.calls).toEqual([]);
    expect(document.activeElement).toBe(named("email"));
  });

  it("the API's refusal of the address shows at the field; any other refusal stays the page's message", async () => {
    net.answer = () => ({ ok: false, status: 409, detail: "already_member" });
    await mount(team());
    await type(named("email"), "m2@example.com");
    await click(button(EN["team.sendInvite"]));
    expect(describedBy(named("email"))).toContain(EN["team.error.already_member"]);
    expect(named("email").value).toBe("m2@example.com");
    expect(at("team-message")).toBeUndefined();
    net.answer = () => ({ ok: false, status: 409, detail: "member_limit_reached" });
    await type(named("email"), "m3@example.com");
    expect(named("email").getAttribute("aria-invalid")).toBeNull();
    await click(button(EN["team.sendInvite"]));
    expect(at("team-message").textContent).toBe(EN["team.error.member_limit_reached"]);
  });
});

const mailbox = () => createElement(MailboxSettings, {
  view: { mailboxes: [], providers: { google: true, microsoft: true } } as never, ingest: null, senders: [], role: "owner", lang: "en", locale: "en-GB", oauth: null,
});
const SMTP = { host: " mail.example.com ", username: "desk", address: "desk@example.com", password: "app-word" };
async function openSmtp() {
  await mount(mailbox());
  await click(button(EN["mail.connectSmtp"]));
}
async function fillSmtp() {
  for (const [name, value] of Object.entries(SMTP)) await type(named(name), value);
}

describe("Settings > Mailbox: the SMTP server on the page's Save", () => {
  it("sends the same body as before and closes", async () => {
    await openSmtp();
    expect(at("kit-settings-footer")).toBeUndefined();
    await fillSmtp();
    await click(at("kit-settings-save"));
    expect(net.calls).toEqual([{
      method: "PUT", path: "mailbox/smtp",
      body: { scope: "own", host: "mail.example.com", port: 587, security: "starttls", username: "desk", password: "app-word", address: "desk@example.com" },
    }]);
    expect(at("mailbox-own-smtp")).toBeUndefined();
    expect(at("mailbox-message").textContent).toBe(EN["mail.connected"]);
  });

  it("a missing field sends nothing and takes the focus, the first one in page order; Enter saves", async () => {
    await openSmtp();
    await type(named("address"), "desk@example.com");
    await enter(named("address"));
    expect(net.calls).toEqual([]);
    expect(document.activeElement).toBe(named("host"));
    expect(describedBy(named("password"))).toContain(EN["mail.error.smtp_missing_password"]);
  });

  it("a refusal about one field shows there and keeps what was typed; another one shows in the section", async () => {
    net.answer = () => ({ ok: false, status: 422, detail: "smtp_invalid_port" });
    await openSmtp();
    await fillSmtp();
    await click(at("kit-settings-save"));
    expect(describedBy(document.querySelector<HTMLElement>('[name="port"]')!)).toContain(EN["mail.error.smtp_invalid_port"]);
    expect(document.activeElement).toBe(document.querySelector('[name="port"]'));
    expect(named("password").value).toBe("app-word");
    net.answer = () => ({ ok: false, status: 422, detail: "smtp_auth_revoked" });
    await click(at("kit-settings-save"));
    expect(at("mailbox-own-smtp").querySelector('[role="alert"]')?.textContent).toBe(EN["mail.error.smtp_auth_revoked"]);
    expect(at("mailbox-message")).toBeUndefined();
    expect(smtpErrorField("smtp_auth_revoked")).toBeNull();
  });
});

describe("leaving with unsaved changes", () => {
  function link() {
    const a = document.createElement("a");
    a.href = "/settings/other";
    const went = vi.fn((e: Event) => e.preventDefault());
    a.addEventListener("click", went);
    document.body.append(a);
    return { a, went };
  }
  const closing = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("asks once for several forms; Stay keeps the page, Leave follows the link", async () => {
    await mount(teamSettings());
    const { a, went } = link();
    await click(at("aa-prices-setting-on"));
    await click(at("role-tabs-agent-clients"));
    expect(closing()).toBe(true);
    await click(a);
    expect(all("kit-leave-confirm")).toHaveLength(1);
    expect(went).not.toHaveBeenCalled();
    await click(button("Stay on this page"));
    expect(all("kit-leave-confirm")).toHaveLength(0);
    await click(a);
    await click(button("Leave without saving"));
    expect(went).toHaveBeenCalledTimes(1);
  });

  it("stops asking after a save and after a discard", async () => {
    await mount(teamSettings());
    const { a, went } = link();
    for (const done of ["kit-settings-save", "kit-settings-discard"]) {
      await click(at("aa-prices-setting-on"));
      expect(closing()).toBe(true);
      await click(at(done));
      expect(closing()).toBe(false);
      await click(a);
    }
    expect(all("kit-leave-confirm")).toHaveLength(0);
    expect(went).toHaveBeenCalledTimes(2);
  });
});

describe("the form hook", () => {
  it("keeps what is typed during a save, unsaved, and does not send twice", async () => {
    let finish: (r: { ok: true }) => void = () => {};
    const sent: string[] = [];
    function Demo() {
      const form = useKitForm({
        initial: { name: "Riverside" },
        onSubmit: (v) => {
          sent.push(v.name);
          return new Promise<{ ok: true }>((resolve) => (finish = resolve));
        },
      });
      return createElement("form", form.formProps, createElement("input", form.field("name")), createElement("button", { type: "submit" }, "Go"),
        createElement("output", null, form.dirty ? "unsaved" : "saved"));
    }
    await mount(createElement(Demo));
    await type(named("name"), "Lotus");
    await click(button("Go"));
    await click(button("Go"));
    await type(named("name"), "Lotus Travel");
    await act(async () => finish({ ok: true }));
    expect(sent).toEqual(["Lotus"]);
    expect(named("name").value).toBe("Lotus Travel");
    expect(document.querySelector("output")?.textContent).toBe("unsaved");
  });
});

it("no page-local field style in the two pages' files", () => {
  for (const f of ["components/team/TeamAdmin.tsx", "components/mail/MailboxSettings.tsx"]) {
    const src = readFileSync(f, "utf8");
    expect(src).not.toMatch(/const \w*field\w*: React\.CSSProperties/i);
    expect(src).not.toMatch(/<(input|select|textarea)\b/);
  }
});
