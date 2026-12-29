// @vitest-environment jsdom
// AA-1336: the access log says that routine views are hidden, its chip lists them, the other filters keep the choice,
// and neither shows where the filter lists no routine view.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuditPage, LogFilter } from "@/lib/accessLog";
import { MESSAGES } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
const { AccessLogView } = await import("@/components/settings/AccessLogView");

const PAGE: AuditPage = { events: [], next_cursor: null, retention_months: 12, oldest: "2026-01-01T00:00:00+00:00", timezone: "Asia/Ho_Chi_Minh" };
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  push.mockClear();
});

async function show(filter: LogFilter) {
  const box = document.body.appendChild(document.createElement("div"));
  await act(async () => {
    root = createRoot(box);
    root.render(createElement(AccessLogView, { initial: PAGE, members: null, filter, lang: "en", locale: "en-AU" }));
  });
  const at = (id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  return { at, click, button };
}

describe("routine views in the access log", () => {
  it("are hidden with a line that says so, and one press lists them", async () => {
    const p = await show({ actor: "user" });
    expect(p.at("log-routine-note")?.textContent).toBe(MESSAGES.en["log.routineNote"]);
    await p.click(p.at("log-routine"));
    expect(push).toHaveBeenLastCalledWith("/settings/access-log?actor=user&routine=show");
  });

  it("stay listed when another filter is applied, and go with Clear filters", async () => {
    const p = await show({ routine: "show", from: "2026-10-01" });
    expect(p.at("log-routine-note")).toBeNull();
    await p.click(p.button(MESSAGES.en["log.apply"]));
    expect(push).toHaveBeenLastCalledWith("/settings/access-log?routine=show&from=2026-10-01");
    await p.click(p.button(MESSAGES.en["log.reset"]));
    expect(push).toHaveBeenLastCalledWith("/settings/access-log");
  });

  it("have no switch and no line where the filter lists none", async () => {
    for (const f of [{ action: "view" }, { outcome: "denied" }, { actor: "ai" }] as LogFilter[]) {
      const p = await show(f);
      expect(p.at("log-routine"), JSON.stringify(f)).toBeNull();
      expect(p.at("log-routine-note")).toBeNull();
      act(() => root?.unmount());
      document.body.innerHTML = "";
      root = null;
    }
  });
});
