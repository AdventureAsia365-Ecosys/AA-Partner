// AA-1437 (step 10b): the CRM and the Content studio read as one product: one product name in both shells and the
// studio's page title, one plan name (lib/plan.ts) with one Plan and billing page, the CRM add-on never called "the
// plan", and one AA price line (AaPriceMeta) on the CRM's AA prices page and the studio's.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ToastProvider } from "@/app/_kit";
import { STUDIO_MESSAGES } from "@/app/_kit/local/studio/studio.messages";
import { CRM_ADD_ONS_PATH } from "@/lib/addOns";
import { MESSAGES } from "@/lib/i18n";
import { PLAN_PAGE_PATH, planName, planPageHref } from "@/lib/plan";
import { agencyPlanHref } from "@/lib/planServer";
import { PRODUCT_BRAND, PRODUCT_LINE, PRODUCT_NAME } from "@/lib/product";
import type { Session } from "@/lib/session";
import type { TeamPage } from "@/lib/team";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/settings/team" }));
const { TeamAdmin } = await import("@/components/team/TeamAdmin");
const { AaPriceMeta } = await import("@/components/aaTariff/AaTariffView");
const { ProductBrand } = await import("@/app/_kit/local/ProductBrand");

const read = (rel: string) => readFileSync(path.join(__dirname, "..", rel), "utf8");
const STUDIO_URL = "https://agency.example.test";
const SESSION = { at: "token", iss: "iss", sub: "sub", tid: "t-1" } as unknown as Session;

describe("one product name", () => {
  it("the CRM, the studio's title and its brand link name the same product in both languages", () => {
    for (const lang of ["en", "vi"] as const) {
      expect(MESSAGES[lang]["app.name"]).toBe(PRODUCT_NAME);
      expect(STUDIO_MESSAGES[lang].metaTitle).toBe(PRODUCT_NAME);
      expect(STUDIO_MESSAGES[lang].brandHomeAria.startsWith(PRODUCT_NAME)).toBe(true);
    }
    expect(`${PRODUCT_BRAND} ${PRODUCT_LINE}`).toBe(PRODUCT_NAME);
  });

  it("no studio shell text still names the old Partner Portal", () => {
    const text = JSON.stringify(STUDIO_MESSAGES);
    expect(text).not.toContain("Partner Portal");
    expect(text).not.toContain("Cổng đối tác");
  });

  it("one sidebar draws the one brand block for both shells, and both frames carry the one name", () => {
    const html = renderToString(createElement(ProductBrand));
    expect(html).toContain(PRODUCT_BRAND);
    expect(html).toContain(PRODUCT_LINE);
    // AA-1450: one AgencySidebar, rendered by both shells.
    expect(read("app/_kit/local/AgencySidebar.tsx")).toContain("<ProductBrand");
    for (const shell of ["app/_kit/local/CrmShell.tsx", "app/_kit/local/studio/PortalShell.tsx"]) {
      expect(read(shell), shell).toContain("<AgencySidebar");
      expect(read(shell), shell).toContain("<AgencyTopbar");
    }
    for (const shell of ["app/_kit/local/CrmShell.tsx", "app/_kit/local/studio/PortalShell.tsx"]) {
      expect(read(shell), shell).toContain("appName={PRODUCT_NAME}");
    }
  });
});

describe("one plan name", () => {
  it("formats a plan tier one way", () => {
    expect(planName("growth")).toBe("Growth");
    expect(planName("business_plus")).toBe("Business plus");
    expect(planName("  starter ")).toBe("Starter");
    expect(planName("")).toBe("");
    expect(planName(null)).toBe("");
    expect(planName(undefined)).toBe("");
  });

  it("every studio page that names the plan uses planName", () => {
    expect(read("app/_kit/local/studio/PortalShell.tsx")).toContain('t("plan", planName(planTier))');
    expect(read("app/(studio)/portal/_components/DashboardTab.tsx")).toContain("formatPlanName(planName)");
    expect(read("app/(studio)/portal/_components/PlaceholderTabs.tsx")).toContain("const titleCase = planName;");
  });

  it("the CRM never calls its add-on level the plan", () => {
    for (const lang of ["en", "vi"] as const) {
      for (const level of ["free", "core", "pro"] as const) {
        const text = MESSAGES[lang][`team.plan.${level}`];
        expect(text, `${lang} ${level}`).toMatch(/^CRM /);
        expect(text).not.toMatch(/Plan:|Gói:/);
      }
    }
  });

  it("the studio's page is called Plan and billing, as the CRM's link to it", () => {
    expect(STUDIO_MESSAGES.en.navBilling).toBe(MESSAGES.en["plan.page"]);
    expect(STUDIO_MESSAGES.vi.navBilling).toBe(MESSAGES.vi["plan.page"]);
  });
});

describe("one plan page", () => {
  it("is the studio's Plan and billing page when the person may open the studio", () => {
    expect(planPageHref(STUDIO_URL, STUDIO_URL, "yes")).toBe(PLAN_PAGE_PATH);
    expect(planPageHref(STUDIO_URL, "https://partner.example.test", "yes")).toBe(`${STUDIO_URL}${PLAN_PAGE_PATH}`);
    // CIS could not say: the link stays (the studio says what is wrong), as the sidebar's does
    expect(planPageHref(STUDIO_URL, STUDIO_URL, "unknown")).toBe(PLAN_PAGE_PATH);
  });

  it("is the CRM's Add-ons page for a CRM-only member or without a studio", () => {
    expect(planPageHref(STUDIO_URL, STUDIO_URL, "no")).toBe(CRM_ADD_ONS_PATH);
    expect(planPageHref("", STUDIO_URL, "yes")).toBe(CRM_ADD_ONS_PATH);
  });

  it("asks CIS only with a session and a studio URL", async () => {
    const asked: string[] = [];
    const access = async (url: string) => {
      asked.push(url);
      return "yes" as const;
    };
    const cfg = { cisApiUrl: "https://cis.example.test", contentStudioUrl: STUDIO_URL, publicOrigin: STUDIO_URL };
    expect(await agencyPlanHref(cfg, null, access)).toBeNull();
    expect(asked).toEqual([]);
    expect(await agencyPlanHref(cfg, SESSION, access)).toBe(PLAN_PAGE_PATH);
    expect(await agencyPlanHref({ ...cfg, contentStudioUrl: "" }, SESSION, access)).toBe(CRM_ADD_ONS_PATH);
    expect(asked).toEqual(["https://cis.example.test"]);
  });

  it("the Team page names the CRM add-on, keeps the seat count and links to the plan page", () => {
    const page = {
      members: [{ member_id: "m-1", role: "owner", status: "active", open_trips: 0, is_me: true, invited_email: null }],
      invitations: [],
      plan: { plan: "core", member_limit: 5, seats_used: 2, allowed_features: [] },
    } as unknown as TeamPage;
    const render = (planHref?: string | null) =>
      renderToString(createElement(ToastProvider, null, createElement(TeamAdmin, { page, queue: null, lang: "en", locale: "en-AU", planHref })));
    const html = render(PLAN_PAGE_PATH);
    expect(html).toContain("CRM Core");
    expect(html).toContain("2 of 5 seats used");
    expect(html).not.toContain("Plan: Core");
    expect(html).toContain('data-testid="team-plan-page-link"');
    expect(html).toContain(`href="${PLAN_PAGE_PATH}"`);
    expect(render(null)).not.toContain("team-plan-page-link");
  });
});

describe("one AA price line", () => {
  const view = { priced_on: "2026-12-01", tier_code: "gold", tours_priced: 3, catalog_tours: 120 };

  it("shows the date, the tier and the count, the count under one hook", () => {
    const html = renderToString(createElement(AaPriceMeta, { view, lang: "en", locale: "en-GB", testId: "tariff-meta" }));
    expect(html).toContain('data-testid="tariff-meta"');
    expect(html).toContain('data-testid="aa-price-coverage"');
    expect(html).toContain("Priced tours: 3 of 120");
    expect(html).toContain("Gold");
  });

  it("reads the same on the CRM page and the studio page for the same answer", () => {
    const crm = renderToString(createElement(AaPriceMeta, { view, lang: "en", locale: "en-GB", testId: "tariff-meta" }));
    const studio = renderToString(createElement(AaPriceMeta, { view, lang: "en", locale: "en-GB", testId: "studio-prices-meta" }));
    expect(crm.replace("tariff-meta", "x")).toBe(studio.replace("studio-prices-meta", "x"));
    expect(read("app/(crm)/aa-tariff/page.tsx")).toContain("<AaPriceMeta");
    expect(read("app/(studio)/portal/aa-prices/page.tsx")).toContain("<AaPriceMeta");
    // both pages carry the one page title
    expect(read("app/(studio)/portal/aa-prices/page.tsx")).toContain('t(lang, "tariff.title")');
  });

  it("no count without AA's numbers", () => {
    const html = renderToString(
      createElement(AaPriceMeta, { view: { ...view, tours_priced: null }, lang: "en", locale: "en-GB", testId: "m" }),
    );
    expect(html).not.toContain("aa-price-coverage");
  });
});
