// @vitest-environment jsdom
// AA-1340: an agency or a trip without a name reads as words, never as a piece of its id; a staff time is the reader's
// own zone after hydration, labelled, and the server page is kept (React error 418 otherwise).
import { act, createElement, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plural } from "@/lib/i18n";
import { partyText, type BreakglassAgency, type SessionView } from "@/lib/staffConsole";
import type { StaffExtraNight } from "@/components/staff/ExtraNightsBoard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const { ExtraNightsBoard } = await import("@/components/staff/ExtraNightsBoard");
const { BreakglassStart } = await import("@/components/staff/BreakglassStart");
const { SessionBanner } = await import("@/components/staff/SessionBanner");
const { SessionHistory } = await import("@/components/staff/SessionHistory");

const ID = "824ac043-95cd-4b98-9e6a-9ba539a26202";
const SESSION = {
  session_id: "s1", tenant_id: ID, kind: "support", ticket_ref: "SUP-1042", reason_code: null, status: "active",
  started_at: "2026-12-29T01:00:00Z", expires_at: "2026-12-29T09:00:00Z", ended_at: null,
} as unknown as SessionView;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

/** The served HTML, then the hydrated text; fails on a hydration mismatch. */
async function hydrate(el: ReactElement): Promise<{ served: string; box: HTMLElement }> {
  const box = document.createElement("div");
  box.innerHTML = renderToString(el);
  document.body.appendChild(box);
  const served = box.textContent ?? "";
  const recovered = vi.fn();
  await act(async () => {
    root = hydrateRoot(box, el, { onRecoverableError: recovered });
  });
  expect(recovered).not.toHaveBeenCalled();
  return { served, box };
}

function browserIn(timeZone: string) {
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...real.call(this), timeZone };
  });
}

describe("names", () => {
  it("an unnamed trip on the extra nights board is a word; the reference is the second line", async () => {
    const row = {
      tenant_id: ID, agency_name: "SYNTHETIC agency", trip_ref: "824ac043", tour_title: null, request_id: "r1", place: "Hue",
      check_in: "2027-01-02", check_out: "2027-01-03", position: "before", rooms: 1, adults: 2, children: 1,
    } as unknown as StaffExtraNight;
    const { box } = await hydrate(createElement(ExtraNightsBoard, { items: [row], lang: "en", locale: "en-GB" }));
    const ref = [...box.querySelectorAll("span")].find((s) => s.textContent === "824ac043")!;
    expect(ref.previousElementSibling?.textContent).toBe("Trip");
    expect(box.textContent).toContain("1 room · 2 adults, 1 child");
  });

  it("an unnamed agency in the emergency picker has words first and its reference in brackets", async () => {
    const agency = { tenant_id: ID, agency_name: null, agency_status: "active", my_session_expires_at: null } as unknown as BreakglassAgency;
    const { box } = await hydrate(createElement(BreakglassStart, { agencies: [agency], minutes: null, lang: "en", locale: "en-GB" }));
    expect(box.innerHTML).toContain("Agency without a name (824ac043)");
  });

  it("the emergency confirmation names an unnamed agency too", async () => {
    const agency = { tenant_id: ID, agency_name: null, agency_status: "active", my_session_expires_at: null } as unknown as BreakglassAgency;
    const { box } = await hydrate(createElement(BreakglassStart, { agencies: [agency], minutes: null, lang: "en", locale: "en-GB" }));
    const type = async (el: HTMLInputElement | HTMLSelectElement, value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
        el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      });
    const [picker, reason] = [...box.querySelectorAll("select")];
    await type(picker, ID);
    await type(reason, "service_outage");
    await type(box.querySelector("input")!, "INC-7");
    await act(async () => (box.querySelector('[data-testid="staff-breakglass-start"]') as HTMLButtonElement).click());
    expect(document.body.textContent).toContain("You will read Agency without a name (824ac043)");
  });

  it("counts read in the singular", () => {
    expect(plural("en", "staff.ops.views", 1)).toBe("1 time");
    expect(plural("en", "staff.release.viewNote", 1)).toContain("(opened 1 time so far)");
    expect(plural("en", "requests.lines", 1)).toBe("1 line");
    expect([partyText("en", 1, 1), partyText("en", 2, 0), partyText("vi", 1, 1)]).toEqual(["1 adult, 1 child", "2 adults, 0 children", "1 người lớn, 1 trẻ em"]);
  });
});

describe("times", () => {
  it.each([["Asia/Bangkok", "4:00", "GMT+7"], ["Australia/Sydney", "8:00", "GMT+11"]])("the banner and the history are in %s after hydration", async (zone, clock, label) => {
    browserIn(zone);
    for (const el of [
      createElement(SessionBanner, { session: SESSION, agencyName: "A", lang: "en", locale: "en-GB" }),
      createElement(SessionHistory, { sessions: [SESSION], lang: "en", locale: "en-GB" }),
    ]) {
      const { served, box } = await hydrate(el);
      expect(served).toContain("UTC");
      expect(box.textContent).not.toContain("UTC");
      expect(box.textContent).toMatch(new RegExp(label.replace("+", "\\+")));
      expect(box.textContent).toMatch(new RegExp(`(${clock}|${Number(clock.split(":")[0]) + 12}:00)`));
      act(() => root?.unmount());
      root = null;
    }
  });
});
