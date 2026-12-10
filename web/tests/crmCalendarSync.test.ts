// @vitest-environment jsdom
// AA-1011 (S310): the Calendar card on the CRM's Settings > Your calendar, for a CRM-only member (no studio role). One
// card for both homes (components/calendar/CalendarSyncPanel.tsx); the CRM wrapper writes through the BFF with
// return_to "crm"; the studio wrapper keeps its own route handler. Statuses: connected, needs a reconnect, Adventure
// Asia's setup (vendor_rejected), disconnecting; EN and VI.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type FC, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioLang } from "@/app/_kit/local/studio/StudioLang";
import { CALENDAR_SYNC_MESSAGES } from "@/components/calendar/calendarSync.messages";
import type { CalendarConnection, CalendarConnectionsView } from "@/lib/calendarSync";
import { MESSAGES } from "@/lib/i18n";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {} }) }));

const { CrmCalendarSync } = await import("@/components/calendar/CrmCalendarSync");
const { CalendarSyncPanel } = await import("@/components/calendar/CalendarSyncPanel");

const CONNECTION = "00000000-0000-4000-8000-00000000c011";

function connection(over: Partial<CalendarConnection> = {}): CalendarConnection {
  return {
    calendar_connection_id: CONNECTION,
    member_id: CONNECTION,
    provider: "google",
    scope: "mine",
    status: "active",
    address: "lan@lantern-bay.example.test",
    failure_class: null,
    last_sync_at: "2030-03-10T03:00:00Z",
    last_ok_at: "2030-03-10T03:00:00Z",
    event_count: 4,
    revoked_at: null,
    created_at: "2030-03-01T03:00:00Z",
    ...over,
  };
}

function view(connections: CalendarConnection[]): CalendarConnectionsView {
  return { connections, providers: { google: true, microsoft: false }, kinds: ["departure", "task"] };
}

function render(v: CalendarConnectionsView, lang: "en" | "vi" = "en"): string {
  const card = createElement(CrmCalendarSync, { view: v });
  // The kit language provider of every CRM page (app/(crm)/layout.tsx); children go as the third argument.
  const Lang = StudioLang as unknown as FC<{ lang: "en" | "vi"; locale: string; children?: ReactNode }>;
  return renderToString(createElement(Lang, { lang, locale: lang === "vi" ? "vi-VN" : "en-AU" }, card));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CRM Settings > Your calendar", () => {
  it("offers the connect for a member with no calendar yet, Microsoft not available until AA sets it up", () => {
    const html = render(view([]));
    expect(html).toContain('data-testid="crm-calendar-sync"');
    expect(html).toContain('data-testid="calendar-google-connect"');
    expect(html).toContain('data-testid="calendar-microsoft-unavailable"');
    expect(html).not.toContain("AA-1011");
  });

  it("shows a connected calendar with its status and the disconnect", () => {
    const html = render(view([connection()]));
    expect(html).toContain("lan@lantern-bay.example.test");
    expect(html).toContain("Up to date");
    expect(html).toContain('data-testid="calendar-google-disconnect"');
    expect(html).not.toContain('data-testid="calendar-google-reconnect"');
  });

  it("asks a reconnect only for what the member can fix; AA's own setup says so instead", () => {
    const reconnect = render(view([connection({ failure_class: "permission_missing" })]));
    expect(reconnect).toContain("Needs a reconnect");
    expect(reconnect).toContain('data-testid="calendar-google-reconnect"');
    const aa = render(view([connection({ failure_class: "vendor_rejected" })]));
    expect(aa).toContain("Adventure Asia is finishing the setup");
    expect(aa).toContain('data-testid="calendar-google-aa-setup"');
    expect(aa).not.toContain('data-testid="calendar-google-reconnect"');
    const leaving = render(view([connection({ status: "revoked" })]));
    expect(leaving).toContain("Disconnecting");
    expect(leaving).not.toContain('data-testid="calendar-google-disconnect"');
  });

  it("speaks Vietnamese", () => {
    const html = render(view([connection({ failure_class: "vendor_rejected" })]), "vi");
    expect(html).toContain(CALENDAR_SYNC_MESSAGES.vi.health_aa_setup);
    expect(html).toContain(CALENDAR_SYNC_MESSAGES.vi.disconnect);
    expect(html).not.toContain("Adventure Asia is finishing the setup");
  });

  it("has every new message in both languages", () => {
    for (const key of ["health_aa_setup", "aaSetupHint", "err_calendar_scope_not_granted"] as const) {
      expect(CALENDAR_SYNC_MESSAGES.en[key], key).toBeTruthy();
      expect(CALENDAR_SYNC_MESSAGES.vi[key], key).toBeTruthy();
      expect(CALENDAR_SYNC_MESSAGES.vi[key], key).not.toBe(CALENDAR_SYNC_MESSAGES.en[key]);
    }
    for (const key of ["calSync.title", "calSync.subtitle", "calSync.link", "calSync.feed", "calSync.fromCalendar"] as const) {
      expect(MESSAGES.en[key], key).toBeTruthy();
      expect(MESSAGES.vi[key], key).toBeTruthy();
      expect(MESSAGES.vi[key], key).not.toBe(MESSAGES.en[key]);
    }
  });
});

describe("the card's writes", () => {
  it("the CRM card's writes go to the BFF line of the path after calendar/connections", async () => {
    const calls: Array<[string, RequestInit]> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return Response.json({ detail: "calendar_scope_not_granted" }, { status: 409 });
    }));
    const { crmPost } = await import("@/components/calendar/CrmCalendarSync");
    const res = await crmPost("oauth/start", { provider: "google", scope: "mine", return_to: "crm" });
    expect(calls[0][0]).toBe("/bff/calendar/connections/oauth/start");
    expect(calls[0][1].method).toBe("POST");
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ provider: "google", scope: "mine", return_to: "crm" });
    expect(res).toMatchObject({ ok: false, detail: "calendar_scope_not_granted" });
    await crmPost(`${CONNECTION}/disconnect`);
    expect(calls[1][0]).toBe(`/bff/calendar/connections/${CONNECTION}/disconnect`);
  });

  it("the shared card never imports a transport (a studio page must not pull in the CRM's bffClient)", () => {
    const src = readFileSync(path.join(__dirname, "..", "components", "calendar", "CalendarSyncPanel.tsx"), "utf8");
    expect(src).not.toContain("@/lib/bffClient");
    expect(src).not.toMatch(/["'`]\/bff\//);
    expect(src).not.toContain("@/lib/studio/calendar");
    const crm = readFileSync(path.join(__dirname, "..", "components", "calendar", "CrmCalendarSync.tsx"), "utf8");
    expect(crm).toContain('returnTo="crm"');
    const studio = readFileSync(path.join(__dirname, "..", "app", "(studio)", "portal", "_components", "CalendarSyncCard.tsx"), "utf8");
    expect(studio).toContain('returnTo="studio"');
    expect(studio).not.toContain("@/components/calendar/CrmCalendarSync");
  });

  it("renders the panel with any transport and words a refused consent", () => {
    const send = vi.fn();
    const html = renderToString(
      createElement(CalendarSyncPanel, { view: null, send, returnTo: "studio", returnPath: "/x", onChanged: () => {} }),
    );
    expect(html).toContain('data-testid="calendar-google-unavailable"'); // a failed read: nothing to connect
    expect(send).not.toHaveBeenCalled();
    expect(CALENDAR_SYNC_MESSAGES.en.err_calendar_scope_not_granted).toMatch(/tick/);
  });
});
