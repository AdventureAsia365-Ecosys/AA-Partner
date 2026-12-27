// @vitest-environment jsdom
// AA-1238: the remaining CRM editors (clients, tasks, commissions, invoices, refunds, the trip's lines and proposal, the
// cancel dialog, the AI cards) ask before they close with something typed that is not saved: "Stay" keeps it, "Leave"
// closes, an unchanged editor and a saved one close at once, a refused save keeps the text. Then the related faults:
// text typed for one record never shows for the next one opened. Invented data only.
import { cancelChanged } from "@/lib/cancelTrip";
import type { CancelPreview } from "@/lib/pipeline";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";
import { sameAnswers, type PlanPage } from "@/lib/planningForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

Element.prototype.scrollIntoView = () => {}; // jsdom has none (the kit RowMenu calls it)

type Answer = { ok: boolean; status: number; data?: unknown; detail?: string };
type Call = { method: string; path: string; body?: unknown };
const REFUSED: Answer = { ok: false, status: 500, detail: "down" };
const net = vi.hoisted(() => ({ calls: [] as Call[], answer: null as null | ((c: Call) => Answer | Promise<Answer>), pushed: [] as string[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: (to: string) => net.pushed.push(to) }) }));
vi.mock("@/lib/bffClient", async (original) => ({
  ...(await original<object>()),
  bffSend: async (method: string, path: string, body?: unknown) => {
    if (method !== "GET" && !path.includes("dry_run=true")) net.calls.push({ method, path, body });
    return net.answer!({ method, path, body });
  },
}));
const { NewClientForm } = await import("@/components/clients/NewClientForm");
const { TasksBoard } = await import("@/components/workflows/TasksBoard");
const { CommissionActions } = await import("@/components/commissions/CommissionActions");
const { PartnerCommissionsTable } = await import("@/components/partners/PartnerCommissionsTable");
const { TravellerInfoPanel } = await import("@/components/pipeline/TravellerInfoPanel");
const { CancelDialog } = await import("@/components/pipeline/StageDialogs");
const { AiDraftPanel } = await import("@/components/pipeline/AiDraftPanel");
const { AiSupplierConfirmPanel } = await import("@/components/pipeline/AiSupplierConfirmPanel");
const { LinesPanel } = await import("@/components/ledger/LinesPanel");
const { SuppliersView } = await import("@/components/ledger/SuppliersView");
const { InvoiceMoney } = await import("@/components/invoices/InvoiceMoney");
const { InvoicesPanel } = await import("@/components/invoices/InvoicesPanel");
const { RefundActions } = await import("@/components/invoices/RefundActions");
const { ProposalPanel } = await import("@/components/proposals/ProposalPanel");
const { AgencyBlockNote } = await import("@/components/proposals/AgencyBlockNote");
const { DateInput } = await import("@/components/DateInput");

// --- data -------------------------------------------------------------------------------------------------------------
const PAGES: PlanPage[] = [
  { key: "style", fields: [{ name: "notes", type: "text", required: false }, { name: "interests", type: "multi_select", required: false, options: ["food", "art"] }] },
] as unknown as PlanPage[];
const PREVIEW = {
  trip_id: "t-1", from_stage: "booked", cancel_reason_code: "client_request", dry_run: true, effects: [],
  payments: [{ payment_id: "p-1", invoice_number: "INV-1", amount: "100.00", currency: "USD", received_on: "2031-01-05", refund_amount: "80.00", refundable: "100.00", needs_invoice: false }],
};
const DRAFT = { ai_draft_id: "d-1", outcome: "ok", text: "A kind reply", drafted_at: "2031-01-05T00:00:00Z" };
const PROPOSED = {
  ai_draft_id: "d-2", outcome: "ok", rejected: 0,
  lines: [{ code: "L1", booking_line_id: "l-1", title: "Flight", status: "confirmed", confirmation_no: "AB1", service_from: null, service_to: null, times: null }],
};
const line = (id: string, over: object = {}) => ({
  booking_line_id: id, trip_id: "t-1", supplier_kind: "agency", agency_supplier_id: "s-1", supplier_name: "Orchid Air Desk", category: "flight", due_at: null,
  bundled: false, status: "planning", title: `Flight ${id}`, confirmation_no: null, service_from: null, service_to: null, collect: "agency", visible_to_travelers: false,
  read_only: false, aa: null, money: null, ...over,
});
const LINES = [line("l-1"), line("l-2")];
const supplier = (id: string, name: string) => ({ agency_supplier_id: id, kind: "own", builtin: false, name, category: "flight", line_count: 0, has_contact_name: false, has_contact_email: false });
const SUPPLIERS = [supplier("s-1", "Orchid Air Desk"), supplier("s-2", "Harbour Visa Desk")];
const refund = (over: object = {}) => ({ refund_id: "r-1", invoice_id: "i-1", payment_id: "p-9", amount: "20.00", currency: "USD", reason: "Late start", status: "approved", ...over });
const payment = (id: string) => ({ payment_id: id, entry_kind: "payment", amount: "60.00", refundable_amount: "60.00", received_on: "2031-01-05", method: "cash", reference: null });
const INVOICE = {
  invoice_id: "i-1", trip_id: "t-1", kind: "deposit", status: "open", number: "INV-1", currency: "USD", total_amount: "200.00", balance_amount: "80.00",
  paid_amount: "120.00", refunded_amount: "0.00", actions: ["record_payment"], payments: [payment("p-1"), payment("p-2")], refund_requests: [],
};
const COMMISSION = {
  commission_id: "c-1", trip_id: "t-1", trip_title: "Lanterns", supplier_name: "Orchid Air Desk", status: "expected", due_on: "2031-02-01",
  commission_expected: { amount: "50.00", currency: "USD" },
};
const PARTNER_COMMISSION = {
  partner_commission_id: "pc-1", trip_id: "t-1", trip_ref: "T1", trip_title: "Lanterns", start_date: null, sales_partner_id: "sp-1", rate: "10", basis: "revenue",
  basis_amount: "500.00", pax: null, amount: "50.00", currency: "USD", amount_base: null, base_currency: null, due_on: null, status: "approved",
};
const PROPOSAL = { proposal_id: "pr-1", kind: "text", version: 1, status: "draft", body: "Three calm days", currency: "USD", total_amount: "900.00", deposit_amount: "300.00", balance_due_on: "2031-02-01", terms_doc_id: null, accepted_at: null };
const row = (id: string) => ({ schedule_id: id, kind: "balance", seq: 1, amount: "600.00", currency: "USD", due_on: "2031-02-01", status: "due" });
const lifecycle = (over: object = {}) => ({ trip_id: "t-1", stage: "proposal", proposals: [PROPOSAL], schedule: [row("sc-1"), row("sc-2")], payments: [], deposit_paid: false, portal_unlocked: false, portal: { s3: 0, waiver_required: false, travellers: [] }, ...over });

function reply(c: Call): Answer {
  const data = c.path.includes("dry_run=true") ? PREVIEW
    : c.path.endsWith("/ai/draft") ? DRAFT
    : c.path.endsWith("/supplier-confirmation") ? PROPOSED
    : c.path.endsWith("/accept") ? { decision: "accepted" }
    : c.path.endsWith("/discard") ? { decision: "discarded" }
    : c.path.endsWith("/aa-extra-nights") && c.method === "GET" ? { requests: [] }
    : { traveler_id: "tr-1", link_path: "/x", invited: [] };
  return { ok: true, status: 200, data };
}

// --- helpers ----------------------------------------------------------------------------------------------------------
const roots: Root[] = [];
beforeEach(() => {
  net.calls = [];
  net.pushed = [];
  net.answer = reply;
});
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
});
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = (text: string, inside: ParentNode = document) => [...inside.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const inner = (id: string) => (find(id)!.querySelector("button") ?? find(id)!) as HTMLElement;
const escape = () => act(async () => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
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

const lines = () => mount(el(LinesPanel, { tripId: "t-1", view: { trip_id: "t-1", lines: LINES, base_currency: "USD", booking_validation_level: "basic" }, suppliers: SUPPLIERS }));
const suppliers = () => mount(el(SuppliersView, { suppliers: SUPPLIERS, categories: ["flight", "visa"] }));
const invoiceMoney = (over: object = {}) => mount(el(InvoiceMoney, { invoice: { ...INVOICE, ...over }, onMessage: () => {} }));
const proposal = (over: object = {}) => mount(el(ProposalPanel, { view: lifecycle(over), terms: [], party: [], clientOrigin: null }));
const commission = () => mount(el(CommissionActions, { commission: COMMISSION }));
async function menu(item: string) {
  await click(inner("commission-menu"));
  await click([...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent?.trim() === item)!);
}
const dateIn = (id: string) => find(id)!.querySelector<HTMLInputElement>('[data-testid="date-input"]')!;
const named = (id: string, name: string) => find(id)!.querySelector<Control>(`[name="${name}"]`)!;
const ASK = "unsaved-close-confirm";
const stay = () => click(button("Stay on this page"));
const leave = () => click(button("Leave without saving"));
const confirmIn = (id: string) => click([...find(id)!.querySelectorAll("button")].at(-1)!);

interface Editor {
  name: string;
  open: () => Promise<unknown>;
  /** There while the editor is open. */
  editor: string;
  field: () => Control;
  value?: string;
  /** The editor's own Cancel / Close button. */
  cancel: () => Element;
  save: () => Promise<unknown>;
  /** A dialog or a drawer: Escape, the backdrop and the x close it too. */
  dialog?: boolean;
}
const EDITORS: Editor[] = [
  {
    name: "new client", editor: "new-client-drawer", dialog: true,
    open: async () => { await mount(el(NewClientForm, {})); await click(inner("new-client-open")); },
    field: () => find("new-client")!.querySelector("input")!, cancel: () => button("Cancel", find("new-client")!), save: () => submit("new-client"),
  },
  {
    name: "new task", editor: "task-new", dialog: true,
    open: async () => {
      await mount(el(TasksBoard, { list: { buckets: null, counts: null, timezone: "UTC", digest: false, can_set_digest: false }, scope: "mine", members: [] }));
      await click(inner("tasks-new-open"));
    },
    field: () => named("task-new", "title"), cancel: () => button("Cancel", find("task-new")!), save: () => submit("task-new"),
  },
  {
    name: "commission claim", editor: "commission-claim-form", dialog: true,
    open: async () => { await commission(); await click(find("commission-actions")!.querySelector("button")!); },
    field: () => named("commission-claim-form", "reference"), cancel: () => [...find("commission-claim-form")!.querySelectorAll("button")].at(-1)!, save: () => submit("commission-claim-form"),
  },
  {
    name: "commission received", editor: "commission-receive-form", dialog: true,
    open: async () => { await commission(); await menu("Record received"); },
    field: () => named("commission-receive-form", "amount"), value: "45", cancel: () => [...find("commission-receive-form")!.querySelectorAll("button")].at(-1)!,
    save: async () => { await submit("commission-receive-form"); await confirmIn("commission-receive-confirm"); },
  },
  {
    name: "commission write-off", editor: "commission-write-off-form", dialog: true,
    open: async () => { await commission(); await menu("Write off"); },
    field: () => named("commission-write-off-form", "note"), cancel: () => [...find("commission-write-off-form")!.querySelectorAll("button")].at(-1)!,
    save: async () => { await submit("commission-write-off-form"); await confirmIn("commission-write-off-confirm"); },
  },
  {
    name: "sales partner payout", editor: "partner-pay-drawer", dialog: true,
    open: async () => { await mount(el(PartnerCommissionsTable, { items: [PARTNER_COMMISSION], names: { "sp-1": "Harbour Agents" }, owner: true })); await click(inner("partner-commission-pay")); },
    field: () => [...find("partner-pay-drawer")!.querySelectorAll("input")].at(-1)!, cancel: () => button("Cancel", find("partner-pay-drawer")!),
    save: async () => { await click([...find("partner-pay-drawer")!.querySelectorAll("button")].at(-2)!); await confirmIn("partner-commission-pay-confirm"); },
  },
  {
    name: "cancel trip refund", editor: "cancel-dialog", dialog: true, value: "10.00",
    open: () => mount(createElement(Closing, { render: (onClose) => el(CancelDialog, { tripId: "t-1", presetReason: "client_request", onClose, onDone: onClose }) })),
    field: () => find("cancel-refund-amount") as HTMLInputElement, cancel: () => inner("cancel-confirm").closest("[data-kit-modal=footer]")!.querySelector("button")!,
    save: async () => { await type(find("cancel-typed")!, "CANCEL"); await click(inner("cancel-confirm")); },
  },
  {
    name: "add a line", editor: "ledger-add-form",
    open: async () => { await lines(); await click([...find("trip-bookings")!.querySelectorAll("button")].at(-1)!); },
    field: () => named("ledger-add-form", "title"), cancel: () => button("Close", find("ledger-add-form")!), save: () => submit("ledger-add-form"),
  },
  {
    name: "line money", editor: "ledger-money-form", value: "120",
    open: async () => { await lines(); await click(moneyButton("l-1")); },
    field: () => find("ledger-money-form")!.querySelector("input")!, cancel: () => moneyButton("l-1"), save: () => click(button("Save", find("ledger-money-form")!)),
  },
  {
    name: "line deadline", editor: "line-edit-form", value: "20/02/2031",
    open: async () => { await lines(); await click(inner("line-edit-service")); },
    field: () => dateIn("line-edit-form"), cancel: () => button("Close", find("line-edit-form")!), save: () => submit("line-edit-form"),
  },
  {
    name: "new supplier", editor: "supplier-add-form",
    open: async () => { await suppliers(); await click([...find("suppliers-view")!.querySelectorAll("button")].at(-1)!); },
    field: () => named("supplier-add-form", "name"), cancel: () => button("Close", find("supplier-add-form")!), save: () => submit("supplier-add-form"),
  },
  {
    name: "supplier", editor: "supplier-edit-form",
    open: async () => { await suppliers(); await click(button("Open")); },
    field: () => named("supplier-edit-form", "name"), cancel: () => button("Close", find("supplier-edit-form")!), save: () => submit("supplier-edit-form"),
  },
  {
    name: "payment", editor: "payment-form", value: "70",
    open: async () => { await invoiceMoney(); await click([...find("invoice-money")!.querySelectorAll("button")].at(-1)!); },
    field: () => named("payment-form", "amount"), cancel: () => button("Cancel", find("payment-form")!),
    save: async () => { await submit("payment-form"); await confirmIn("payment-confirm"); },
  },
  {
    name: "refund request", editor: "refund-request-form",
    open: async () => { await invoiceMoney(); await click(find("payment-row")!.querySelector("button")!); },
    field: () => named("refund-request-form", "reason"), cancel: () => button("Cancel", find("refund-request-form")!), save: () => submit("refund-request-form"),
  },
  {
    name: "refund returned", editor: "refund-execute-form",
    open: async () => { await mount(el(RefundActions, { refund: refund(), onMessage: () => {} })); await click(find("refund-request")!.querySelector("button")!); },
    field: () => named("refund-execute-form", "reference"), cancel: () => button("Cancel", find("refund-execute-form")!),
    save: async () => { await submit("refund-execute-form"); await confirmIn("refund-execute-confirm"); },
  },
  {
    name: "typed invoice", editor: "invoice-typed-form",
    open: async () => { await mount(el(InvoicesPanel, { tripId: "t-1", invoices: [], schedule: [], timeZone: "UTC" })); await click(find("trip-invoices")!.querySelector("button")!); },
    field: () => find("invoice-line-input")!.querySelector("input")!, cancel: () => button("Cancel", find("invoice-typed-form")!),
    save: async () => { await type(find("invoice-line-input")!.querySelectorAll("input")[2], "30"); await submit("invoice-typed-form"); },
  },
  {
    name: "proposal draft", editor: "proposal-form",
    open: async () => { await proposal(); await click(find("proposal-current")!.querySelector("button")!); },
    field: () => named("proposal-form", "body"), cancel: () => button("Cancel", find("proposal-form")!), save: () => submit("proposal-form"),
  },
  {
    name: "mark paid", editor: "mark-paid-form", value: "20/02/2031",
    open: async () => { await proposal(); await click(find("schedule-row")!.querySelector("button")!); },
    field: () => dateIn("mark-paid-form"), cancel: () => button("Cancel", find("mark-paid-form")!), save: () => submit("mark-paid-form"),
  },
  {
    name: "extra nights", editor: "extra-nights-form",
    open: async () => { await mount(el(AgencyBlockNote, { blockType: "lodging", tripId: "t-1" })); await click(inner("extra-nights-ask")); },
    field: () => find("extra-nights-place") as HTMLInputElement, cancel: () => button("Close", find("extra-nights-form")!),
    save: async () => { await type(dateIn("extra-nights-form"), "20/02/2031"); await submit("extra-nights-form"); },
  },
];
const moneyButton = (id: string) => button("Money", find(`line-${id}`)!);
const useOpen = () => useState(true);
function Closing({ render }: { render: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useOpen();
  return open ? render(() => setOpen(false)) : null;
}

describe.each(EDITORS)("the $name editor", (e) => {
  const value = e.value ?? "Mai Lan";
  const box = () => find(e.editor)!.closest<HTMLElement>('[role="dialog"]')!;
  const ways: [string, () => Promise<unknown>][] = [["its own button", () => click(e.cancel())]];
  if (e.dialog) {
    ways.push(["Escape", escape], ["the backdrop", () => click(box().parentElement!)], ["the x", () => click(box().querySelector('button[aria-label="Close"]')!)]);
  }

  it.each(ways)("asks when it closes by %s with something typed: stay keeps it, leave closes", async (_way, close) => {
    await e.open();
    await type(e.field(), value);
    await close();
    expect(find(ASK)?.textContent).toContain("Leave without saving?");
    await stay();
    expect(e.field().value).toBe(value);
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
    await type(e.field(), value);
    await type(e.field(), before);
    await click(e.cancel());
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
  });

  it("closes after a save without a question", async () => {
    await e.open();
    await type(e.field(), value);
    await e.save();
    expect(net.calls).toHaveLength(1);
    expect(find(ASK)).toBeNull();
    expect(find(e.editor)).toBeNull();
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).toBeNull();
  });

  it("keeps the text of a refused save, and still asks", async () => {
    net.answer = (c) => (c.method === "GET" || c.path.includes("dry_run=true") ? reply(c) : REFUSED);
    await e.open();
    await type(e.field(), value);
    await e.save();
    expect(e.field().value).toBe(value);
    await click(e.cancel());
    expect(find(ASK)).not.toBeNull();
  });

  it("asks once when a link leaves the page", async () => {
    await e.open();
    await type(e.field(), value);
    await click(find("other-page")!);
    expect(document.querySelectorAll('[data-testid="kit-leave-confirm"]')).toHaveLength(1);
    await stay();
    expect(e.field().value).toBe(value);
  });

  it("starts from its own record again after leaving", async () => {
    await e.open();
    const before = e.field().value;
    await type(e.field(), value);
    await click(e.cancel());
    await leave();
    for (const r of roots.splice(0)) act(() => r.unmount());
    document.body.innerHTML = "";
    await e.open();
    expect(e.field().value).toBe(before);
  });
});

describe("the fill-in form of the traveller info card", () => {
  const TRIP = { trip: { trip_id: "t-1", stage: "qualifying", trip_style: null, intake_completeness: {} }, stage2_link: null };
  function Card() {
    const [open, setOpen] = useOpen();
    return el(TravellerInfoPanel, { view: TRIP, stage2: { pages: PAGES, answers: { notes: "Quiet rooms", interests: ["food", "art"] } }, clientOrigin: null, fillOpen: open, setFillOpen: setOpen, notify: () => {} });
  }
  const notes = () => find("plan-notes") as HTMLTextAreaElement;

  it("asks with a changed answer, closes at once without one and after a save", async () => {
    await mount(createElement(Card));
    await type(notes(), "A ground floor room");
    await escape();
    expect(find(ASK)).not.toBeNull();
    await stay();
    expect(notes().value).toBe("A ground floor room");
    await type(notes(), "Quiet rooms");
    await click(find("plan-interests-food")!);
    await click(find("plan-interests-food")!); // picked again: the same answers in another order
    await escape();
    expect(find(ASK)).toBeNull();
    expect(find("fill-dialog")).toBeNull();
  });

  it("closes after a save without a question", async () => {
    await mount(createElement(Card));
    await type(notes(), "A ground floor room");
    await submit("plan-form");
    expect(net.calls).toHaveLength(1);
    expect(find(ASK)).toBeNull();
    expect(find("fill-dialog")).toBeNull();
  });

  it("compares answers as they would be sent", () => {
    expect(sameAnswers(PAGES, null, { notes: null, interests: ["art", "food"] }, { interests: ["food", "art"] })).toBe(true);
    expect(sameAnswers(PAGES, null, { notes: "a" }, {})).toBe(false);
  });
});

describe("the AI cards", () => {
  const CARDS = [
    {
      name: "draft", editor: "ai-draft-drawer", decide: "ai-draft-discard", result: "ai-draft-result", write: () => submit("ai-draft-form"),
      open: async () => { await mount(el(AiDraftPanel, { tripId: "t-1", settings: { ai_enabled: true }, isOwner: true })); await click(inner("ai-draft-open")); },
      reopen: () => click(inner("ai-draft-open")),
    },
    {
      name: "supplier confirmation", editor: "ai-supplier-confirm-drawer", decide: "ai-supplier-confirm-discard", result: "ai-supplier-confirm-result", write: () => submit("ai-supplier-confirm-read"),
      open: async () => { await mount(el(AiSupplierConfirmPanel, { tripId: "t-1", lines: LINES, suppliers: SUPPLIERS, closed: false })); await click(inner("ai-supplier-confirm-open")); },
      reopen: () => click(inner("ai-supplier-confirm-open")),
    },
  ];
  const textarea = () => document.querySelector("textarea")!;

  it.each(CARDS)("$name: a result nobody decided on asks; decided, it closes at once and the next opens empty", async (c) => {
    await c.open();
    await type(textarea(), "Is the boat dry?");
    await c.write();
    expect(find(c.result)).not.toBeNull();
    await escape();
    expect(find(ASK)).not.toBeNull();
    await stay();
    expect(find(c.result)).not.toBeNull();
    await click(inner(c.decide));
    await escape();
    expect(find(ASK)).toBeNull();
    expect(find(c.editor)).toBeNull();
    await c.reopen();
    expect(textarea().value).toBe("");
    expect(find(c.result)).toBeNull();
  });

  it.each(CARDS)("$name: untouched closes at once", async (c) => {
    await c.open();
    await escape();
    expect(find(ASK)).toBeNull();
    expect(find(c.editor)).toBeNull();
  });

  it.each(CARDS)("$name: asks while the result is being made, and one that arrives after leaving is not shown for the next text", async (c) => {
    let answer: (a: Answer) => void = () => {};
    net.answer = () => new Promise<Answer>((done) => (answer = done));
    await c.open();
    await type(textarea(), "Is the boat dry?");
    await c.write();
    await escape();
    expect(find(ASK)).not.toBeNull();
    await leave();
    expect(find(c.editor)).toBeNull();
    await c.reopen();
    await act(async () => answer({ ok: true, status: 200, data: { ...DRAFT, ...PROPOSED, text: "Late" } }));
    expect(find(c.result)).toBeNull();
  });

  it.each(CARDS)("$name: asks while a second result is being made for the same text", async (c) => {
    await c.open();
    await type(textarea(), "Is the boat dry?");
    await c.write();
    await click(inner(c.decide));
    let answer: (a: Answer) => void = () => {};
    net.answer = () => new Promise<Answer>((done) => (answer = done));
    await c.write();
    expect(find(c.result)).toBeNull();
    await escape();
    expect(find(ASK)).not.toBeNull();
    await stay();
    await act(async () => answer({ ok: true, status: 200, data: { ...DRAFT, ...PROPOSED } }));
    expect(find(c.result)).not.toBeNull();
  });

  it.each(CARDS)("$name: stays open while a decision is being sent, so a refusal is seen", async (c) => {
    await c.open();
    await type(textarea(), "Is the boat dry?");
    await c.write();
    let answer: (a: Answer) => void = () => {};
    net.answer = () => new Promise<Answer>((done) => (answer = done));
    await click(inner(c.decide));
    await escape();
    expect(find(ASK)).toBeNull();
    expect(find(c.editor)).not.toBeNull();
    await act(async () => answer({ ok: false, status: 409, detail: "refused" } as unknown as Answer));
    expect(document.querySelector(`[data-testid="${c.editor}"] [role="alert"]`)).not.toBeNull();
    expect(find(c.result)).not.toBeNull();
  });
});

describe("what counts as set in the cancel dialog", () => {
  const preview = (over: Partial<CancelPreview> = {}): CancelPreview => ({
    trip_id: "t-1", from_stage: "booked", cancel_reason_code: "other", dry_run: true, effects: [],
    payments: [
      { payment_id: "p1", refund_amount: "40.00", needs_invoice: false },
      { payment_id: "p2", refund_amount: "0.00", needs_invoice: true },
    ], ...over,
  } as unknown as CancelPreview);
  const same = { p1: "40.00" };

  it.each([
    ["nothing set", "policy", preview(), same, {}, false],
    ["no figures yet", "policy", null, {}, { a: true }, false],
    ["a charge other than the policy's, before its figures", "override", null, {}, {}, true],
    ["the charge waived", "waive", preview(), same, {}, true],
    ["a refund changed", "policy", preview(), { p1: "10.00" }, {}, true],
    ["a refund typed back", "policy", preview(), same, { a: false }, false],
    ["a payment without an invoice has no refund to set", "policy", preview(), { p1: "40.00", p2: "9.00" }, {}, false],
    ["a commission kept", "policy", preview(), same, { a: true }, true],
    ["waiting for Adventure Asia", "waive", preview({ cancellation: { status: "pending" } as never }), { p1: "1.00" }, { a: true }, false],
  ] as const)("%s", (_name, mode, shown, refunds, kept, changed) => {
    expect(cancelChanged(mode, shown, refunds, kept)).toBe(changed);
  });
});

describe("text typed for one record never shows for the next", () => {
  it("line money: another line opens on its own amounts, after the question", async () => {
    await lines();
    await click(moneyButton("l-1"));
    await type(find("ledger-money-form")!.querySelector("input")!, "500");
    await click(moneyButton("l-2"));
    expect(find(ASK)).not.toBeNull();
    await leave();
    expect(find("line-l-2")!.contains(find("ledger-money-form"))).toBe(true);
    expect(find("ledger-money-form")!.querySelector("input")!.value).toBe("");
  });

  it("line money: the field stays the same element while it is typed in, so the focus stays", async () => {
    await lines();
    await click(moneyButton("l-1"));
    const cost = find("ledger-money-form")!.querySelector("input")!;
    cost.focus();
    await type(cost, "5");
    expect(document.activeElement).toBe(cost);
  });

  it("refund request: another payment opens its own form after the question", async () => {
    await invoiceMoney();
    const ask = () => [...document.querySelectorAll('[data-testid="payment-row"]')].at(-1)!.querySelector("button")!;
    await click(find("payment-row")!.querySelector("button")!);
    await type(named("refund-request-form", "reason"), "Rain");
    await click(ask());
    await leave();
    expect(named("refund-request-form", "reason").value).toBe("");
    expect(find("payment-row")!.contains(find("refund-request-form"))).toBe(false);
  });

  it("mark paid: the method picked for one payment is not the next one's", async () => {
    await proposal();
    await click(find("schedule-row")!.querySelector("button")!);
    await type(find("mark-paid-method")!, "cash");
    await click(document.querySelectorAll('[data-testid="schedule-row"]')[1].querySelector("button")!);
    await leave();
    expect((find("mark-paid-method") as HTMLSelectElement).value).toBe("bank_transfer");
  });

  it("typed invoice: include the trip is off again for the next invoice", async () => {
    await mount(el(InvoicesPanel, { tripId: "t-1", invoices: [], schedule: [], timeZone: "UTC" }));
    const open = () => click(find("trip-invoices")!.querySelector("button")!);
    const box = () => find("invoice-typed-form")!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await open();
    await click(box());
    const [what, , unit] = find("invoice-line-input")!.querySelectorAll("input");
    await type(what, "Fee");
    await type(unit, "30");
    await submit("invoice-typed-form");
    expect(net.calls[0].body).toMatchObject({ include_trip_lines: true });
    await open();
    expect(box().checked).toBe(false);
  });

  it("cancel trip: the figures shown are those of the reason picked last", async () => {
    const answers: ((a: Answer) => void)[] = [];
    net.answer = () => new Promise<Answer>((done) => answers.push(done));
    await mount(el(CancelDialog, { tripId: "t-1", onClose: () => {}, onDone: () => {} }));
    const options = [...(find("cancel-reason") as HTMLSelectElement).options].map((o) => o.value);
    await type(find("cancel-reason")!, options[1]);
    await type(find("cancel-reason")!, options[2]);
    await act(async () => answers[0]({ ok: true, status: 200, data: PREVIEW }));
    expect(find("cancel-effects")).toBeNull();
    await act(async () => answers[1]({ ok: true, status: 200, data: PREVIEW }));
    expect(find("cancel-effects")).not.toBeNull();
  });
});

describe("two forms open on one page", () => {
  it("ask once for one leave, and each for its own Cancel", async () => {
    await invoiceMoney();
    await click(find("payment-row")!.querySelector("button")!);
    await click([...find("invoice-money")!.querySelectorAll("button")].at(-1)!);
    await type(named("refund-request-form", "reason"), "Rain");
    await type(named("payment-form", "amount"), "70");
    let left = 0;
    find("other-page")!.addEventListener("click", (e) => { e.preventDefault(); left += 1; });
    await click(find("other-page")!);
    expect(document.querySelectorAll('[data-testid="kit-leave-confirm"]')).toHaveLength(1);
    await leave();
    expect(find("kit-leave-confirm")).toBeNull();
    expect(left).toBe(1);
    await click(button("Cancel", find("payment-form")!));
    await leave();
    expect(find("payment-form")).toBeNull();
    expect(named("refund-request-form", "reason").value).toBe("Rain");
  });
});

describe("a date the field cannot read", () => {
  it("holds the form back instead of sending no date", async () => {
    await mount(createElement("form", { "data-testid": "f" }, el(DateInput, { name: "d", label: "Day", readAs: "Read as", invalid: "Not a date" })));
    const form = find("f") as HTMLFormElement;
    expect(form.checkValidity()).toBe(true);
    await type(dateIn("f"), "31/31/2031");
    expect(dateIn("f").validationMessage).toBe("Not a date");
    await type(dateIn("f"), "20/02/2031");
    expect(form.checkValidity()).toBe(true);
  });
});

describe("the typed invoice form when the trip closes", () => {
  it("does not ask for a form that is no longer on the page", async () => {
    function Trip() {
      const [closed, setClosed] = useState(false);
      const close = createElement("button", { key: "close", "data-testid": "close-trip", onClick: () => setClosed(true) }, "Close the trip");
      return [close, createElement("div", { key: "card" }, el(InvoicesPanel, { tripId: "t-1", invoices: [], schedule: [], timeZone: "UTC", closed }))];
    }
    await mount(createElement(Trip));
    await click(find("trip-invoices")!.querySelector("button")!);
    await type(find("invoice-line-input")!.querySelector("input")!, "Fee");
    await click(find("close-trip")!);
    expect(find("invoice-typed-form")).toBeNull();
    await click(find("other-page")!);
    expect(find("kit-leave-confirm")).toBeNull();
  });
});
