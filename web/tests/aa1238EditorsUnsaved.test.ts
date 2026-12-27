// @vitest-environment jsdom
// AA-1238: the automation, campaign, sales partner and New trip editors ask before they close with changes that are not
// saved, on every way to close (Escape, backdrop, x, Cancel) and when the page is left by a link. "Stay" keeps the text,
// "leave" closes, an unchanged editor and a saved one close at once. Invented data only.
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";
import type { CampaignItem, CampaignOptions } from "@/lib/campaigns";
import type { WorkflowOptions } from "@/lib/workflows";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = { ok: boolean; status: number; data?: unknown; detail?: string };
type Call = { method: string; path: string };
const PREVIEW = { eligible: 3, excluded: {}, daily_limit: 100, days: 1, over_cap: false };
const REFUSED: Answer = { ok: false, status: 500, detail: "down" };
const net = vi.hoisted(() => ({ calls: [] as Call[], answer: null as null | ((c: Call) => Answer | Promise<Answer>) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/lib/bffClient", async (original) => ({
  ...(await original<object>()),
  bffSend: async (method: string, path: string) => {
    if (method !== "GET") net.calls.push({ method, path });
    return net.answer!({ method, path });
  },
}));
const { RuleEditor } = await import("@/components/workflows/RuleEditor");
const { CampaignsPanel } = await import("@/components/campaigns/CampaignsPanel");
const { PartnerForm } = await import("@/components/partners/PartnerForm");
const { NewTripDrawer } = await import("@/components/pipeline/NewTripDrawer");

const DETAIL = {
  campaign_id: "c-1", name: "Spring news", locale: "en", subject: "Hello", body: "Old text", channel_account_id: null, aa_tours: [],
  aa_content_id: null, brand_only: true, audience_tags: [], state: "draft", hold_code: null, gate_codes: [], version: 1,
};
const READS: Record<string, unknown> = {
  tags: { tags: [] },
  "trip-sources": { sources: [{ code: "phone", channel: "phone", label: null }] },
  campaigns: { feature_allowed: true, can_send: true, items: [] },
  "campaigns/c-1": DETAIL,
  "campaigns/c-2": { ...DETAIL, campaign_id: "c-2", name: "Autumn news" },
};
const SAVED = { trip_id: "t-1", title: "Mai Lan", campaign_id: "c-9", gate_codes: [], version: 2, state: "draft" };
function reads(c: Call, write: Answer | Promise<Answer>): Answer | Promise<Answer> {
  return c.method === "GET" ? { ok: true, status: 200, data: READS[c.path] } : write;
}

const roots: Root[] = [];
beforeEach(() => {
  net.calls = [];
  net.answer = (c) => reads(c, { ok: true, status: 200, data: SAVED });
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});

const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = (text: string, inside: ParentNode = document) => [...inside.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const escape = () => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
async function type(el: Element, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function mount(children: ReactNode, lang: "en" | "vi" = "en") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const link = createElement("a", { href: "/clients", "data-testid": "other-page" }, "Clients");
  await act(async () => root.render(createElement(StudioLang, { lang, locale: "en-GB" } as Parameters<typeof StudioLang>[0],
    createElement(ToastProvider, null, link, children))));
}

/** A parent that holds the editor open until it closes, as the page does. */
function Held({ render }: { render: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(true);
  return open ? render(() => setOpen(false)) : null;
}

const OPTIONS: WorkflowOptions = {
  trigger_kinds: ["stage_enter", "manual"], events: [], date_anchors: [], special_dates: [], due_anchors: ["created"], task_kinds: [],
  merge_fields: [], waiting_on: [], condition_keys: [],
};
const CAMPAIGN_OPTIONS: CampaignOptions = {
  feature_allowed: true, mailboxes: [], tags: [], blocks: [], daily_limit: 100, max_recipients: 500, client_origin: null, tripplanner_origin: null,
};
const row = (id: string, name: string): CampaignItem => ({
  campaign_id: id, name, state: "draft", hold_code: null, gate_codes: [], scheduled_at: null, started_at: null, finished_at: null,
  recipient_count: 0, excluded: {}, counts: { queued: 0, planned: 0, skipped: 0, unsubscribed: 0 } as CampaignItem["counts"], version: 1, created_at: null,
});
const campaigns = () => createElement(CampaignsPanel, {
  lang: "en", options: CAMPAIGN_OPTIONS, initial: { feature_allowed: true, can_send: true, items: [row("c-1", "Spring news"), row("c-2", "Autumn news")] },
});

interface Editor {
  name: string;
  open: (lang?: "en" | "vi") => Promise<void>;
  editor: string;
  field: () => HTMLInputElement;
  /** The editor's own Cancel / Close button. */
  cancel: string;
  save: () => Promise<void>;
  dialog: boolean;
  /** Saving closes the editor (the campaign editor stays open after Save). */
  closesOnSave: boolean;
}
const EDITORS: Editor[] = [
  {
    name: "automation", editor: "wf-editor", cancel: "Cancel", dialog: true, closesOnSave: true,
    open: (lang = "en") => mount(createElement(Held, {
      render: (close) => createElement(RuleEditor, { lang: "en", options: OPTIONS, templates: [], textTemplates: [], members: [], onClose: close, onSaved: close }),
    }), lang),
    field: () => find("wf-name") as HTMLInputElement,
    save: () => click(find("wf-save")!.querySelector("button")!),
  },
  {
    name: "campaign", editor: "campaign-editor", cancel: "Close", dialog: false, closesOnSave: false,
    open: async (lang = "en") => {
      await mount(campaigns(), lang);
      await click(button("New campaign"));
    },
    field: () => find("campaign-editor")!.querySelector("input")!,
    save: () => click(button("Save draft", find("campaign-editor")!)),
  },
  {
    name: "sales partner", editor: "partner-form", cancel: "Cancel", dialog: true, closesOnSave: true,
    open: (lang = "en") => mount(createElement(Held, {
      render: (close) => createElement(PartnerForm, { open: true, partner: null, base: "USD", lang: "en", onClose: close }),
    }), lang),
    field: () => find("partner-name") as HTMLInputElement,
    save: () => click(find("partner-save")!),
  },
  {
    name: "New trip", editor: "new-trip-drawer", cancel: "Cancel", dialog: true, closesOnSave: true,
    open: async (lang = "en") => {
      await mount(createElement(NewTripDrawer, { lang: "en" }), lang);
      await click(find("new-trip-open")!.querySelector("button")!);
    },
    field: () => find("new-trip-name") as HTMLInputElement,
    save: async () => {
      const consent = find("new-trip-consent") as HTMLInputElement;
      if (!consent.checked) await click(consent);
      await act(async () => (find("new-trip-form") as HTMLFormElement).requestSubmit());
    },
  },
];

const ASK = "unsaved-close-confirm";
const stay = () => click(button("Stay on this page"));
const leave = () => click(button("Leave without saving"));

describe.each(EDITORS)("the $name editor", (e) => {
  const cancel = () => click(button(e.cancel, find(e.editor)!));
  const ways: [string, () => Promise<unknown>][] = [["its own button", cancel]];
  if (e.dialog) {
    ways.push(["Escape", escape], ["the backdrop", () => click(find(e.editor)!.parentElement!)], ["the x", () => click(find(e.editor)!.querySelector('button[aria-label="Close"]')!)]);
  }

  it.each(ways)("asks when it closes by %s with typed text: stay keeps it, leave closes", async (_way, close) => {
    await e.open();
    await type(e.field(), "Mai Lan");
    await close();
    expect(find(ASK)?.textContent).toContain("Leave without saving?");
    await stay();
    expect(find(ASK)).toBeNull();
    expect(e.field().value).toBe("Mai Lan");
    await close();
    await leave();
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
    expect(net.calls).toEqual([]);
  });

  it.each(ways)("closes at once by %s when nothing changed", async (_way, close) => {
    await e.open();
    await close();
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
  });

  it("closes at once when the text was typed back to what it was", async () => {
    await e.open();
    const before = e.field().value;
    await type(e.field(), "Mai Lan");
    await type(e.field(), before);
    await cancel();
    expect(find(e.editor)).toBeNull();
  });

  it("Escape answers the question with stay and does not ask it again", async () => {
    await e.open();
    await type(e.field(), "Mai Lan");
    await cancel();
    expect(find(ASK)).not.toBeNull();
    await escape();
    expect(find(ASK)).toBeNull();
    expect(e.field().value).toBe("Mai Lan");
  });

  it("moves the focus to Stay while it asks, and back to the field", async () => {
    await e.open();
    await type(e.field(), "Mai Lan");
    e.field().focus();
    await cancel();
    expect(document.activeElement?.textContent).toBe("Stay on this page");
    await stay();
    expect(document.activeElement).toBe(e.field());
  });

  it("closes without a question after a save", async () => {
    await e.open();
    await type(e.field(), "Mai Lan");
    await e.save();
    expect(net.calls).toHaveLength(1);
    if (!e.closesOnSave) await cancel();
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
  });

  it("still asks after a refused save, and not while the save runs", async () => {
    let answer: (a: Answer) => void = () => {};
    net.answer = (c) => reads(c, new Promise<Answer>((resolve) => (answer = resolve)));
    await e.open();
    await type(e.field(), "Mai Lan");
    await e.save();
    await act(async () => answer(REFUSED));
    await cancel();
    expect(find(ASK)).not.toBeNull();
    await stay();
    await e.save();
    await cancel();
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
  });

  it("asks when a link leaves the page with typed text, and Escape stays", async () => {
    await e.open();
    await type(e.field(), "Mai Lan");
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).not.toBeNull();
    await escape();
    expect(find("kit-leave-confirm")).toBeNull();
    expect(find(ASK)).toBeNull();
    expect(e.field().value).toBe("Mai Lan");
  });

  it("asks in Vietnamese", async () => {
    await e.open("vi");
    await type(e.field(), "Mai Lan");
    await cancel();
    expect(find(ASK)?.textContent).toContain("Rời trang mà không lưu?");
  });
});

describe("the campaign editor in its list", () => {
  const edit = (n: number) => click(button("Edit", document.querySelectorAll('[data-testid="campaign-row"]')[n]));
  const name = () => find("campaign-editor")!.querySelector("input")!;

  it("asks before another campaign replaces the one with typed text", async () => {
    await mount(campaigns());
    await edit(0);
    await type(name(), "Spring news, new");
    await edit(1);
    expect(find(ASK)).not.toBeNull();
    await stay();
    expect(name().value).toBe("Spring news, new");
    await edit(1);
    await leave();
    expect(name().value).toBe("Autumn news");
    await edit(0);
    expect(find(ASK)).toBeNull();
    expect(name().value).toBe("Spring news");
  });

  it("asks again for what is typed after a save", async () => {
    await mount(campaigns());
    await edit(0);
    await type(name(), "Spring news, new");
    await click(button("Save draft", find("campaign-editor")!));
    await type(name(), "Spring news, newer");
    await click(button("Close", find("campaign-editor")!));
    expect(find(ASK)).not.toBeNull();
  });

  /** The list after a save still holds both campaigns. */
  const listed = (c: Call, write: Answer): Answer | Promise<Answer> => c.path === "campaigns" && c.method === "GET"
    ? { ok: true, status: 200, data: { feature_allowed: true, can_send: true, items: [row("c-1", "Spring news"), row("c-2", "Autumn news")] } }
    : reads(c, write);

  it("does not show one campaign's check result for the next one opened", async () => {
    net.answer = (c) => listed(c, { ok: true, status: 200, data: c.path.endsWith("/preview") ? PREVIEW : SAVED });
    await mount(campaigns());
    await edit(0);
    await click(button("Check who gets it"));
    expect(button("Schedule")).toBeTruthy();
    await edit(1);
    expect(find("campaign-editor")!.querySelector("input")!.value).toBe("Autumn news");
    expect(button("Schedule")).toBeUndefined();
  });

  it("takes no typing while a save or another campaign's load runs", async () => {
    let answer: (a: Answer) => void = () => {};
    const locked = () => find("campaign-editor")!.querySelector("fieldset")!.disabled;
    await mount(campaigns());
    await edit(0);
    expect(locked()).toBe(false);
    net.answer = () => new Promise<Answer>((done) => (answer = done));
    await click(button("Save draft", find("campaign-editor")!));
    expect(locked()).toBe(true);
    net.answer = (c) => listed(c, { ok: true, status: 200, data: SAVED });
    await act(async () => answer({ ok: true, status: 200, data: SAVED }));
    expect(locked()).toBe(false);
    net.answer = () => new Promise<Answer>((done) => (answer = done));
    await edit(1);
    expect(locked()).toBe(true);
    await act(async () => answer({ ok: true, status: 200, data: READS["campaigns/c-2"] }));
    expect(locked()).toBe(false);
  });

  it("does not offer Schedule while text typed after the check is not saved", async () => {
    net.answer = (c) => reads(c, { ok: true, status: 200, data: c.path.endsWith("/preview") ? PREVIEW : { ...SAVED, campaign_id: "c-1", eligible: 3, days: 1 } });
    const editor = () => find("campaign-editor")!;
    const subject = () => [...editor().querySelectorAll("input")].find((i) => i.value.startsWith("Hello"))!;
    const scheduled = () => net.calls.filter((c) => c.path.endsWith("/schedule")).length;
    await mount(campaigns());
    await edit(0);
    await click(button("Check who gets it", editor()));
    expect(button("Schedule", editor())).toBeDefined();
    await type(subject(), "Hello again");
    expect(button("Schedule", editor())).toBeUndefined();
    expect(find("campaign-preview")).toBeNull();
    expect(scheduled()).toBe(0);
    await click(button("Check who gets it", editor()));
    await click(button("Schedule", editor()));
    expect(scheduled()).toBe(1);
    expect(find(ASK)).toBeNull();
    expect(find("campaign-editor")).toBeNull();
  });
});

describe("the New trip drawer opened again", () => {
  it("starts clean: the source chosen for the member is not a change", async () => {
    await mount(createElement(NewTripDrawer, { lang: "en" }));
    const open = () => click(find("new-trip-open")!.querySelector("button")!);
    await open();
    await type(find("new-trip-name")!, "Mai Lan");
    await escape();
    await leave();
    await open();
    expect((find("new-trip-name") as HTMLInputElement).value).toBe("");
    await escape();
    expect(find(ASK)).toBeNull();
    expect(find("new-trip-drawer")).toBeNull();
  });
});
