// AA-1261: the shared chooser page (app/select-agency/page.tsx) never strands a studio-only person who follows a CRM
// link: no agency has the CRM, some agency can be opened -> the one entry decides (/start, no page asked for), unless
// a locked agency's notice is shown, then the widened list. Invented agencies only; the server context, the agency
// lists and the redirect are faked.
import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencyEntry } from "@/lib/landing";

class Redirected extends Error {
  constructor(public readonly to: string) {
    super(`redirect ${to}`);
  }
}

const state: { agencies: AgencyEntry[]; crm: unknown[] } = { agencies: [], crm: [] };

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/serverContext", () => ({
  serverContext: async () => ({
    cfg: { authConfigured: true },
    session: { at: "a", atExp: Math.floor(Date.now() / 1000) + 600, iss: "i", sub: "sub-1", cid: "c", tid: null },
    lang: "en",
    locale: "en-AU",
    path: "/select-agency",
  }),
}));
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("@/lib/session")>()), accessValid: () => true }));
vi.mock("@/lib/openAgency", () => ({
  loadAgencies: async () => ({ agencies: state.agencies, crm: { ok: true, data: state.crm }, studioUnknown: false }),
}));

const { default: SelectAgencyPage } = await import("@/app/select-agency/page");

const QUILL = "1a2b3c4d-0000-4000-8000-000000000002";
const SLATE = "1a2b3c4d-0000-4000-8000-000000000004";
const quill: AgencyEntry = { tenantId: QUILL, name: "Quill Coast Travel", crmRole: null, crmStatus: null, studioRole: "editor" };
const slate: AgencyEntry = { tenantId: SLATE, name: "Slate Isles", crmRole: "owner", crmStatus: "locked", studioRole: null };

async function visit(params: Record<string, string>): Promise<{ to: string } | { html: string }> {
  try {
    const el = (await SelectAgencyPage({ searchParams: Promise.resolve(params) })) as ReactElement;
    return { html: renderToString(createElement(() => el)) };
  } catch (e) {
    if (e instanceof Redirected) return { to: e.to };
    throw e;
  }
}

beforeEach(() => {
  state.agencies = [];
  state.crm = [];
});

describe("the shared chooser for a page of an area the person does not have", () => {
  it("a studio-only person following a CRM link goes to the one entry, not a 'no agency' dead end", async () => {
    state.agencies = [quill];
    expect(await visit({ next: "/home", manual: "1" })).toEqual({ to: "/start" });
    expect(await visit({ next: "/clients/abc", manual: "1" })).toEqual({ to: "/start" });
  });

  it("with a locked agency's notice: the widened list (the studio openable, no page asked for)", async () => {
    state.agencies = [quill, slate];
    const out = await visit({ next: "/home", manual: "1", locked: "1" });
    expect("html" in out).toBe(true);
    const html = (out as { html: string }).html;
    expect(html).toContain("crm-agency-locked");
    expect(html).toContain("Quill Coast Travel");
    expect(html).toContain(`value="${QUILL}"`);
    expect(html).not.toContain('value="/home"'); // the pick lands on the person's work page there
  });

  it("no agency the person can open: the no-agency state", async () => {
    state.agencies = [slate];
    const out = await visit({ next: "/home", manual: "1" });
    expect("html" in out && out.html).toContain("Slate Isles"); // the locked one, shown as locked
    state.agencies = [];
    const none = await visit({ next: "/home", manual: "1" });
    expect("html" in none && none.html).toContain("crm-select-agency");
  });
});
