// @vitest-environment jsdom
// AA-1218: money, legal and delete actions wait for the kit confirm (no request before it, a cancel sends nothing, a
// rejection needs its reason), reversible ones offer Undo, Escape closes only the confirm, and no page uses the
// browser's window.confirm any more.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { MESSAGES } from "@/lib/i18n";
import type { RefundRequest } from "@/lib/invoices";
import type { TeamPage } from "@/lib/team";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { RefundActions } = await import("@/components/invoices/RefundActions");
const { TeamAdmin } = await import("@/components/team/TeamAdmin");
const { useConfirm } = await import("@/components/useConfirm");

const EN = MESSAGES.en;
const roots: Root[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount(element: ReturnType<typeof createElement>): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  await act(async () => {
    const root = createRoot(container);
    roots.push(root);
    root.render(createElement(ToastProvider, null, element));
  });
  return container;
}

async function click(el: Element | null | undefined) {
  expect(el).toBeTruthy();
  await act(async () => {
    (el as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 0));
  });
}

function button(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
}

function stubFetch(): { method: string; url: string; body: unknown }[] {
  const calls: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

const REFUND: RefundRequest = {
  refund_id: "33333333-3333-4333-8333-333333333333",
  invoice_id: "33333333-3333-4333-8333-3333333333a1",
  payment_id: "33333333-3333-4333-8333-3333333333a2",
  amount: "540.00",
  currency: "USD",
  reason: "Client cancelled",
  status: "proposed",
  requested_by: "m-1",
  decided_by: null,
  decided_at: null,
  decision_note: null,
  executed_at: null,
};

describe("refund decisions", () => {
  it("a rejection names the amount, needs a reason and posts only after the confirm", async () => {
    const calls = stubFetch();
    const c = await mount(createElement(RefundActions, { refund: REFUND, role: "owner", lang: "en", locale: "en-AU", onMessage: () => {} }));
    await click(button(c, EN["refund.reject"]));
    expect(calls).toHaveLength(0);
    const dialog = c.querySelector("[data-testid=refund-reject-confirm]")!;
    expect(dialog.textContent).toContain("540.00");
    const action = [...dialog.querySelectorAll("button")].at(-1)!;
    expect(action.disabled).toBe(true);
    const box = dialog.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "  Outside the policy  ");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(action.disabled).toBe(false);
    await click(action);
    expect(calls).toEqual([{ method: "POST", url: `/bff/refund-requests/${REFUND.refund_id}/reject`, body: { note: "Outside the policy" } }]);
  });

  it("Cancel on an approval sends nothing", async () => {
    const calls = stubFetch();
    const c = await mount(createElement(RefundActions, { refund: REFUND, role: "owner", lang: "en", locale: "en-AU", onMessage: () => {} }));
    await click(button(c, EN["refund.approve"]));
    const dialog = c.querySelector("[data-testid=refund-approve-confirm]")!;
    await click([...dialog.querySelectorAll("button")][0]);
    expect(c.querySelector("[data-testid=refund-approve-confirm]")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("team role change", () => {
  const PAGE: TeamPage = {
    members: [
      { member_id: "m-1", role: "owner", status: "active", open_trips: 0, is_me: true, invited_email: null },
      { member_id: "m-2", role: "agent", status: "active", open_trips: 2, is_me: false, invited_email: null },
    ],
    invitations: [],
    plan: { plan: "core", member_limit: 5, seats_used: 2 },
  } as unknown as TeamPage;

  it("asks before the PATCH and sends nothing on cancel", async () => {
    const calls = stubFetch();
    const c = await mount(createElement(TeamAdmin, { page: PAGE, queue: null, lang: "en", locale: "en-AU" }));
    const roleSelect = () => c.querySelectorAll<HTMLSelectElement>("[data-testid=team-member-row] select")[1];
    let select = roleSelect();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "assistant");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const dialog = c.querySelector("[data-testid=team-role-confirm]")!;
    expect(dialog.textContent).toContain(EN["role.assistant"]);
    expect(calls).toHaveLength(0);
    await click([...dialog.querySelectorAll("button")][0]);
    expect(calls).toHaveLength(0);
    select = roleSelect();
    expect(select.value).toBe("agent");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "assistant");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click([...c.querySelector("[data-testid=team-role-confirm]")!.querySelectorAll("button")].at(-1));
    expect(calls).toEqual([{ method: "PATCH", url: "/bff/team/members/m-2", body: { role: "assistant" } }]);
  });
});

describe("useConfirm", () => {
  it("Escape cancels only the confirm, not a drawer listening on window under it", async () => {
    const drawerClosed = vi.fn();
    const answers: (string | null)[] = [];
    function Probe() {
      const { confirm, dialog } = useConfirm();
      const [asked, setAsked] = useState(false);
      useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && drawerClosed();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, []);
      useEffect(() => {
        if (asked) return;
        setAsked(true);
        void confirm({ title: "Delete it?", testId: "probe-confirm" }).then((v) => answers.push(v));
      }, [asked, confirm]);
      return dialog;
    }
    const c = await mount(createElement(Probe));
    expect(c.querySelector("[data-testid=probe-confirm]")).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(answers).toEqual([null]);
    expect(drawerClosed).not.toHaveBeenCalled();
    expect(c.querySelector("[data-testid=probe-confirm]")).toBeNull();
  });
});

describe("no browser dialogs", () => {
  it("no page or component outside the kit calls window.confirm", () => {
    const root = path.resolve(__dirname, "..");
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (name === "node_modules" || name === "_kit" || name.startsWith(".")) continue;
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(tsx?|jsx?)$/.test(name) && /window\.confirm\(/.test(readFileSync(full, "utf8"))) found.push(path.relative(root, full));
      }
    };
    walk(path.join(root, "app"));
    walk(path.join(root, "components"));
    expect(found).toEqual([]);
  });
});
