// @vitest-environment jsdom
// AA-1484: the builder drawer, the AA item form, the supplier e-mails and the companion box of a trip ask before typed
// text is lost ("Stay" keeps it, "Leave" closes; an unchanged editor and a saved one close at once), and the money form of
// a trip line takes USD only. The other editors: aa1238EditorsRest.test.ts. Invented data only.
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = { ok: boolean; status: number; data?: unknown; detail?: string };
type Call = { method: string; path: string; body?: unknown };
const REFUSED: Answer = { ok: false, status: 500, detail: "down" };
const net = vi.hoisted(() => ({ calls: [] as Call[], answer: null as null | ((c: Call) => Answer) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("@/lib/bffClient", async (original) => ({
  ...(await original<object>()),
  bffSend: async (method: string, path: string, body?: unknown) => {
    if (method !== "GET") net.calls.push({ method, path, body });
    return net.answer!({ method, path, body });
  },
}));
const { LinesPanel } = await import("@/components/ledger/LinesPanel");
const { BuilderAaDrawer, useBlockDrawer } = await import("@/components/proposals/BuilderAaDrawer");
const { TripPanel } = await import("@/components/pipeline/TripPanel");

// --- data -------------------------------------------------------------------------------------------------------------
const line = (id: string, over: object = {}) => ({
  booking_line_id: id, trip_id: "t-1", supplier_kind: "agency", agency_supplier_id: "s-1", supplier_name: "Orchid Air Desk", category: "flight", due_at: null,
  bundled: false, status: "planning", title: `Flight ${id}`, confirmation_no: null, service_from: null, service_to: null, collect: "agency", visible_to_travelers: false,
  read_only: false, aa: null, money: null, ...over,
});
const SUPPLIERS = [{ agency_supplier_id: "s-1", kind: "own", builtin: false, name: "Orchid Air Desk", category: "flight", line_count: 0 }];
const TOUR = { source_id: "tour-9", title: "Lantern Hills", country_code: null, duration_days: 5 };
const PRODUCT = {
  tour_source_id: "tour-9", has_fixed_departures: false, departures: [], from_price: null,
  components: [{ component_id: "k-1", kind: "trip_plan", day_no: null }],
};
const MAILS = {
  trip_id: "t-1", locale: "en", skipped: [],
  requests: [["s-1", "Orchid Air Desk"], ["s-2", "Harbour Visa Desk"]].map(([id, name]) => ({
    agency_supplier_id: id, supplier_name: name, category: "flight", line_ids: ["l-1"], include_names: false, has_email: true, conversation_id: "c", message_id: `m-${id}`, subject: "Request", body: "Dear team",
  })),
};

function reply(c: Call): Answer {
  const data = c.path.startsWith("aa/catalog") ? { tours: [TOUR] }
    : c.path.startsWith("aa/products/") ? PRODUCT
    : c.path.endsWith("/supplier-requests") ? MAILS
    : {};
  return { ok: true, status: 200, data };
}

// --- helpers ----------------------------------------------------------------------------------------------------------
const roots: Root[] = [];
beforeEach(() => {
  net.calls = [];
  net.answer = reply;
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = (text: string, inside: ParentNode = document) => [...inside.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
async function type(el: Element, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(proto === HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
const submit = (id: string) => act(async () => (find(id)!.closest("form") ?? find(id)!.querySelector("form")!).requestSubmit());
async function mount(children: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const link = createElement("a", { href: "/clients", "data-testid": "other-page" }, "Clients");
  await act(async () => root.render(createElement(StudioLang, { lang: "en", locale: "en-GB" } as Parameters<typeof StudioLang>[0], createElement(ToastProvider, null, link, children))));
}
/** A component with the props a test needs; the rest of its types do not matter here. */
const el = (component: unknown, props: object) => createElement(component as React.FC<Record<string, unknown>>, { lang: "en", locale: "en-GB", role: "owner", ...props });

const lines = (rows: object[] = [line("l-1"), line("l-2")]) => mount(el(LinesPanel, { tripId: "t-1", view: { trip_id: "t-1", lines: rows, base_currency: "USD", booking_validation_level: "basic" }, suppliers: SUPPLIERS }));
const dateIn = (id: string) => find(id)!.querySelector<HTMLInputElement>('[data-testid="date-input"]')!;
const ASK = "unsaved-close-confirm";
const stay = () => click(button("Stay on this page"));
const leave = () => click(button("Leave without saving"));
const moneyButton = (id: string) => button("Money", find(`line-${id}`)!);
async function pickTour() {
  await click(button("Search", find("aa-add-form")!));
  await type(find("aa-tour")!, "tour-9");
}
/** The builder page's use of the drawer: one block's drawer open, another block to open. */
function DrawerPage() {
  const d = useBlockDrawer();
  const write = async (method: string, path: string, body: object) => {
    net.calls.push({ method, path, body });
    return net.answer!({ method, path, body }).ok;
  };
  const view = { proposal_id: "p-1", trip_id: "t-1", currency: "USD", days: [], room_config: [] };
  return createElement("div", null,
    createElement("button", { onClick: () => d.show("b-1") }, "Block one"),
    createElement("button", { onClick: () => d.show("b-2") }, "Block two"),
    d.blockId && el(BuilderAaDrawer, {
      key: d.blockId, view, blockId: d.blockId, blockType: "other", canMoney: true, suppliers: [], write,
      onUnsaved: d.setUnsaved, ifClean: d.ifClean, onClose: () => d.show(null), onAdded: d.close, unsavedDialog: d.unsavedDialog,
    }));
}
const drawer = async () => { await mount(createElement(DrawerPage)); await click(button("Block one")); };

describe.each([
  {
    name: "builder agency item", editor: "builder-drawer",
    open: async () => { await drawer(); await click(button("Agency item")); },
    field: () => find("builder-agency-title") as HTMLInputElement, close: () => button("Close", find("builder-agency")!),
    save: () => click(button("Add item", find("builder-agency")!)),
  },
  {
    name: "AA item", editor: "aa-add-form",
    open: async () => { await lines(); await click(button("Add AA item")); },
    field: () => find("aa-search") as HTMLInputElement, close: () => button("Close", find("aa-add-form")!),
    save: async () => { await pickTour(); await type(dateIn("aa-add-form"), "20/02/2031"); await submit("aa-add-form"); },
  },
])("the $name editor", (e) => {
  it("asks when it closes with something typed: stay keeps it, leave closes", async () => {
    await e.open();
    await type(e.field(), "Lantern");
    await click(e.close());
    expect(find(ASK)?.textContent).toContain("Leave without saving?");
    await stay();
    expect(e.field().value).toBe("Lantern");
    await click(e.close());
    await leave();
    expect(find(e.editor)).toBeNull();
    expect(net.calls).toEqual([]);
  });

  it("closes at once when nothing changed or the text was typed back", async () => {
    await e.open();
    await type(e.field(), "Lantern");
    await type(e.field(), "");
    await click(e.close());
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
    for (const r of roots.splice(0)) act(() => r.unmount());
    document.body.innerHTML = "";
    await e.open();
    await click(e.close());
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
  });

  it("closes after a save without a question", async () => {
    await e.open();
    await type(e.field(), "Lantern");
    await e.save();
    expect(net.calls).toHaveLength(1);
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).toBeNull();
  });

  it("keeps the text of a refused save, and still asks", async () => {
    net.answer = (c) => (c.method === "GET" ? reply(c) : REFUSED);
    await e.open();
    await type(e.field(), "Lantern");
    await e.save();
    expect(e.field().value).toBe("Lantern");
    await click(e.close());
    expect(find(ASK)).not.toBeNull();
  });

  it("asks once when a link leaves the page", async () => {
    await e.open();
    await type(e.field(), "Lantern");
    await click(find("other-page")!);
    expect(document.querySelectorAll('[data-testid="kit-leave-confirm"]')).toHaveLength(1);
  });
});

describe("the builder drawer", () => {
  it("asks when another block is opened over a typed price, and not after the item was added", async () => {
    await drawer();
    await click(button("Agency item"));
    await type(find("builder-agency-sell")!, "90");
    await click(button("Block two"));
    expect(find(ASK)).not.toBeNull();
    await stay();
    expect((find("builder-agency-sell") as HTMLInputElement).value).toBe("90");
  });

  it("asks for the notes typed for AI ideas, also when another tab is opened", async () => {
    await drawer();
    await click(button("AI ideas"));
    await type(find("builder-ai-ideas")!.querySelector("textarea")!, "They like boats");
    await click(button("Agency item"));
    expect(find(ASK)).not.toBeNull();
    await stay();
    expect(find("builder-ai-ideas")!.querySelector("textarea")!.value).toBe("They like boats");
    await click(button("Agency item"));
    await leave();
    expect(find("builder-agency")).not.toBeNull();
    await click(button("Close", find("builder-agency")!));
    expect(find(ASK)).toBeNull();
    expect(find("builder-drawer")).toBeNull();
  });
});

describe("the AA item form", () => {
  it("has no currency to pick, reads AA's prices and asks for the line in USD", async () => {
    const read: string[] = [];
    net.answer = (c) => { read.push(c.path); return reply(c); };
    await lines();
    await click(button("Add AA item"));
    await pickTour();
    expect(read).toContain("aa/products/tour-9?currency=USD");
    expect(find("aa-add-form")!.textContent).not.toContain("Currency");
    await type(dateIn("aa-add-form"), "20/02/2031");
    await type(find("aa-sell")!, "900");
    await submit("aa-add-form");
    expect(net.calls[0].body).toMatchObject({ currency: "USD", sell_amount: "900" });
  });

  it("keeps the date of a refused ask, and still asks", async () => {
    net.answer = (c) => (c.method === "GET" ? reply(c) : REFUSED);
    await lines();
    await click(button("Add AA item"));
    await pickTour();
    await type(dateIn("aa-add-form"), "20/02/2031");
    await submit("aa-add-form");
    expect(dateIn("aa-add-form").value).toBe("20/02/2031");
    await click(button("Close", find("aa-add-form")!));
    expect(find(ASK)).not.toBeNull();
  });
});

describe("the supplier e-mails", () => {
  const open = async () => {
    await lines();
    await click(button("Request from suppliers"));
    await click(button("Prepare e-mails"));
  };
  const panel = () => find("supplier-requests");
  const bodies = () => [...panel()!.querySelectorAll("textarea")];

  it("close at once when no e-mail was edited", async () => {
    await open();
    await click(button("Close", panel()!));
    expect(find(ASK)).toBeNull();
    expect(panel()).toBeNull();
  });

  it.each(["Close", "Add AA item", "Add line"])("ask when an e-mail was edited and \"%s\" takes them away", async (name) => {
    await open();
    await type(bodies()[0], "Dear team, two seats please");
    await click(button(name));
    expect(find(ASK)).not.toBeNull();
    await stay();
    expect(bodies()[0].value).toBe("Dear team, two seats please");
    await click(button(name));
    await leave();
    expect(panel()).toBeNull();
  });

  it("a sent e-mail does not ask, another one edited still does", async () => {
    await open();
    await type(bodies()[0], "Dear team, two seats please");
    await click(button("Send to Orchid Air Desk"));
    await type(bodies()[1], "Dear team, two visas please");
    await click(button("Close", panel()!));
    expect(find(ASK)).not.toBeNull();
    await stay();
    await type(bodies()[1], "Dear team");
    await click(button("Close", panel()!));
    expect(find(ASK)).toBeNull();
    expect(panel()).toBeNull();
  });
});

describe("the companion box of a trip", () => {
  const trip = () => mount(el(TripPanel, {
    view: {
      trip: { trip_id: "t-1", title: "Lanterns", stage: "inquiry", stage_entered_at: "2031-01-02T03:00:00Z", waiting_on: "agency", start_date: null, end_date: null, month: null, date_flex_days: 0, nights: 5, destinations: [], party_adults: 2, party_child_ages: [], party_type: null, budget_band: null, trip_style: null, owner_member_id: null, is_mine: false, lead_source: "form", lost_reason_code: null, last_inquiry_at: null, created_at: "2031-01-02T03:00:00Z", intake_completeness: { s1: 0, s2: 0, s3: 0 } },
      party: [], tasks: [], notes: [], history: [], submissions: [], allowed_moves: [], can_cancel: false, stage2_link: null,
    },
    members: [], documents: [], initialTab: "travellers", timeZone: "UTC",
  }));
  const box = () => find("trip-add-companion")!.querySelector("input")!;

  it("asks when the page is left with a name typed, and not when it is empty or was added", async () => {
    await trip();
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).toBeNull();
    await type(box(), "Mai Lan");
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).not.toBeNull();
    await stay();
    expect(box().value).toBe("Mai Lan");
    await submit("trip-add-companion");
    expect(net.calls).toHaveLength(1);
    expect(box().value).toBe("");
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).toBeNull();
  });
});

describe("the money form of a line takes USD only", () => {
  const usd = { cost: { amount: "80.00", currency: "USD" }, sell: { amount: "120.00", currency: "USD" }, commission_expected: null };
  const other = { cost: { amount: "2540000.00", currency: "VND" }, sell: { amount: "90.00", currency: "EUR" }, commission_expected: null };
  const open = async (money: object) => { await lines([line("l-1", { money })]); await click(moneyButton("l-1")); };
  const amountIn = (kind: string) => find(`line-money-${kind}`) as HTMLInputElement;
  const save = () => click(button("Save", find("ledger-money-form")!));

  it("has three amounts and no currency to pick", async () => {
    await open(usd);
    expect(find("ledger-money-form")!.querySelectorAll("input")).toHaveLength(3);
    expect(find("ledger-money-form")!.querySelectorAll("select")).toHaveLength(0);
    expect(amountIn("cost").value).toBe("80.00");
    expect(find("line-money-cost-stored")).toBeNull();
  });

  it("shows money stored in another currency as a note over an empty field, and saving sends nothing", async () => {
    await open(other);
    expect([amountIn("cost").value, amountIn("sell").value]).toEqual(["", ""]);
    expect(find("line-money-cost-stored")!.textContent).toContain("2,540,000 VND");
    expect(find("line-money-sell-stored")!.textContent).toContain("90.00 EUR");
    await save();
    expect(net.calls).toEqual([]);
    expect(find("ledger-money-form")).toBeNull();
  });

  it("replaces only the amount typed in USD; the other stored one is not sent", async () => {
    await open(other);
    await type(amountIn("cost"), "100");
    await save();
    expect(net.calls).toEqual([{ method: "PUT", path: "lines/l-1/money", body: { cost: { amount: "100", currency: "USD" } } }]);
  });

  it("refuses an amount that cannot be read and sends nothing", async () => {
    await open(other);
    await type(amountIn("cost"), "ten");
    await save();
    expect(net.calls).toEqual([]);
    expect(find("ledger-message")!.textContent).toContain("in USD");
    expect(amountIn("cost").value).toBe("ten");
  });
});
