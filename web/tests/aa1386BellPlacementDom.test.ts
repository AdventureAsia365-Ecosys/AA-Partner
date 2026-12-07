// @vitest-environment jsdom
// AA-1386 (phone measurement): the open bell panel stays on screen at phone width. At 390 px with the bell's right edge
// at 293 px the right-aligned panel ran off the left edge; it is now fixed to the screen. On a wide screen it stays
// anchored under the bell. Fake bell items only.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: unknown }) => createElement("a", { href, ...rest }, children as never),
}));
vi.mock("@/lib/bffClient", () => ({
  bffSend: vi.fn(async () => ({ ok: true, data: { unseen: 1, items: [{ trip_id: "t-1", trip_title: "Lantern Bay", proposal_id: "p-1", version: 1, name: "proposal.viewed", count: 1, last_at: "2026-12-01T00:00:00Z", detail: {} }] } })),
}));

import { BellMenu } from "@/components/BellMenu";
import { dictionary } from "@/lib/i18n";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.restoreAllMocks();
});

async function openAt(width: number, bellRight: number): Promise<HTMLElement> {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => ({ right: bellRight, bottom: 42, left: bellRight - 36, top: 6, width: 36, height: 36, x: bellRight - 36, y: 6, toJSON: () => ({}) }) as DOMRect,
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(BellMenu, { dict: dictionary("en") })));
  await act(async () => (host!.querySelector('[data-testid="crm-bell"] button') as HTMLButtonElement).click());
  return host.querySelector('[data-testid="crm-bell-list"]') as HTMLElement;
}

describe("bell panel placement", () => {
  it("is fixed to the screen with 16 px margins on a 390 px phone", async () => {
    const panel = await openAt(390, 293);
    expect(panel.dataset.placement).toBe("screen");
    expect(panel.style.position).toBe("fixed");
    expect(panel.style.left).toBe("16px");
    expect(panel.style.right).toBe("16px");
    expect(panel.style.top).toBe("50px");
  });

  it("stays anchored under the bell on a wide screen", async () => {
    const panel = await openAt(1440, 1300);
    expect(panel.dataset.placement).toBe("anchored");
    expect(panel.style.position).toBe("absolute");
  });
});
