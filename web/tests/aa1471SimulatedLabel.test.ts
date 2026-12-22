// AA-1471 (booking.b2b.v1 1.25): AA's label of an invented rehearsal price. The pill (AA's words as text, nothing on a
// real price), the AA prices row and its CSV, "What you sell", the builder's status line, the tour picker's suffix, an
// AA line of a trip, and the read that finds the labels by tour (no tour = no call, a failed read = no label).
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { sellTours } from "@/lib/agencyToday";
import { matchBff } from "@/lib/bff";
import { aaWarningMessage } from "@/lib/builder";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import type { Line, TripLines } from "@/lib/ledger";
import { pricesCsv, toTariffView } from "@/lib/studio/aaPrices";
import { tariffItem } from "./aaTariffFixture";

const LABEL = "simulated - rehearsal";
const ID = "00000000-0000-4000-8000-000000001471";
const PILL = 'data-testid="aa-simulated-price"';

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
const hook = await import("@/components/useAaSimulatedLabels");
const { AaTariffTable } = await import("@/components/aaTariff/AaTariffView");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pill = (label: string | null | undefined) => renderToString(createElement(AaSimulatedPill, { label }));

describe("AaSimulatedPill", () => {
  it("shows AA's words as sent, as text, and nothing on a real price", () => {
    expect(pill(LABEL)).toContain(PILL);
    expect(pill(LABEL)).toContain(LABEL);
    expect(pill("<img src=x>")).toContain("&lt;img src=x&gt;");
    for (const none of [null, undefined, ""]) expect(pill(none)).toBe("");
  });
});

describe("AA prices", () => {
  const table = (label?: string | null) =>
    renderToString(createElement(AaTariffTable, { items: [tariffItem({ simulated_label: label })], lang: "en", locale: "en-AU" }));

  it("marks the row, the CSV and the tour of What you sell; a real price list is unchanged", () => {
    expect(table(LABEL)).toContain(PILL);
    expect(table(null)).not.toContain(PILL);
    expect(table()).not.toContain(PILL);
    const real = pricesCsv([tariffItem()], "USD", "en");
    const marked = pricesCsv([tariffItem({ simulated_label: LABEL }), tariffItem()], "USD", "en");
    expect(real).not.toContain("Price label");
    expect(marked).toContain("Price label");
    expect(marked).toContain(LABEL);
    expect(sellTours([tariffItem(), tariffItem({ simulated_label: LABEL }), tariffItem()])[0].simulatedLabel).toBe(LABEL);
    expect(sellTours([tariffItem()])[0].simulatedLabel ?? null).toBeNull();
  });

  it("passes the studio's answer through", () => {
    const view = toTariffView({ currency: "USD", items: [{ source_id: "T-1", simulated_label: LABEL }] });
    expect(view?.items[0].simulated_label).toBe(LABEL);
  });
});

describe("the builder's status line", () => {
  const tr = (key: string) => MESSAGES.en[key as MessageKey];
  it("says an added item has an invented price", () => {
    expect(aaWarningMessage({ aa_warnings: [], aa_simulated_label: LABEL }, tr)).toEqual({ tone: "warning", text: expect.stringContaining(LABEL) });
    expect(aaWarningMessage({ aa_warnings: [], aa_simulated_label: null }, tr)).toBeNull();
    for (const lang of ["en", "vi"] as const) expect(MESSAGES[lang]["builder.aa.simulated" as MessageKey]).toContain("{label}");
  });
});

describe("labels by tour", () => {
  it("asks once per tour, 40 a call, and never without a tour", () => {
    expect(hook.simulatedLabelPaths([null, undefined, ""])).toEqual([]);
    expect(hook.simulatedLabelPaths(["T-2", "T-1", "T-2", null])).toEqual(["aa/simulated-labels?source_id=T-1&source_id=T-2"]);
    expect(hook.simulatedLabelPaths(Array.from({ length: 41 }, (_, n) => `T-${n}`))).toHaveLength(2);
    expect(matchBff("GET", "aa/simulated-labels")).toBeTruthy();
    expect(matchBff("POST", "aa/simulated-labels")).toBeFalsy();
  });

  it("reads the labels; a failed read gives none", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ labels: { "T-1": LABEL }, checked: true }), { status: 200 })));
    const labels = await hook.readSimulatedLabels(["aa/simulated-labels?source_id=T-1"]);
    expect(hook.simulatedLabel(labels, "T-1")).toBe(LABEL);
    expect(hook.simulatedLabel(labels, "T-2")).toBeNull();
    expect(hook.simulatedLabel(labels, null)).toBeNull();
    expect(hook.simulatedSuffix(labels, "T-1")).toBe(` · ${LABEL}`);
    expect(hook.simulatedSuffix(labels, "T-2")).toBe("");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    expect((await hook.readSimulatedLabels(["aa/simulated-labels?source_id=T-1"])).size).toBe(0);
  });

  it("marks the AA line of a trip, not the agency's own line", async () => {
    vi.resetModules();
    vi.doMock("@/components/useAaSimulatedLabels", () => ({ ...hook, useAaSimulatedLabels: () => new Map([["T-1", LABEL]]) }));
    const { LinesPanel } = await import("@/components/ledger/LinesPanel");
    const base = {
      booking_line_id: ID, trip_id: ID, agency_supplier_id: ID, supplier_name: "Adventure Asia", status: "planning", title: "Invented Lagoon Loop",
      confirmation_no: null, service_from: "2031-01-05", service_to: null, collect: "agency", confirm_class: null, visible_to_travelers: false,
      confirmed_at: null, read_only: true,
    };
    const aa = { sub_status: "quoted", tour_source_id: "T-1", component_kind: "trip_plan", currency: "USD", pax: { adult: 2 }, pending: null, actions: [] };
    const html = (line: object) => {
      const view = { trip_id: ID, lines: [line as Line], base_currency: "USD", booking_validation_level: "basic", lost_reason_hint: null } as TripLines;
      return renderToString(createElement(LinesPanel, { tripId: ID, view, suppliers: [], role: "assistant", lang: "en", locale: "en-AU" }));
    };
    expect(html({ ...base, supplier_kind: "aa", aa })).toContain(PILL);
    expect(html({ ...base, supplier_kind: "aa", aa: { ...aa, tour_source_id: "T-9" } })).not.toContain(PILL);
    expect(html({ ...base, supplier_kind: "agency", read_only: false })).not.toContain(PILL);
    vi.doUnmock("@/components/useAaSimulatedLabels");
  });
});
