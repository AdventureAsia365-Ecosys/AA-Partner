// AA-1370 (contract tenant.entitlements.v1 1.13, launch pricing): while CIS serves the plan fees as reference prices
// only, GET /v1/billing `quote` carries `launch_free: true` and a 0.00 total; the Billing card keeps every line at its
// reference price, says "Free at launch" and shows a 0 total with no yearly price. Invented products and amounts only.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dueSoFar, quoteView, type BillingMoneyRecord } from "@/lib/studio/billingMoney";

const { comparePlansKey, planFeeKey, planFeeSubKey, QuoteCard, QuoteLines } = await import("@/app/(studio)/portal/_components/QuoteCard");

const plain = (s: string) => s.replace(/[  ]/g, " ");

const launch: BillingMoneyRecord = {
  billing_currency: "USD",
  plan_tier: "growth",
  price_usd_monthly: 349,
  overage_usd: 0,
  quote: {
    currency: "USD",
    lines: [
      { kind: "subscription", product: "content", plan_key: "content.growth", name: "Content studio Growth", quantity: 1, unit_price: "349", amount: "349" },
    ],
    subtotal: "349",
    discount: "0",
    pilot_free: false,
    launch_free: true,
    monthly_total: "0.00",
    annual_paid_months: 10,
    annual_total: "0.00",
  },
};

describe("launch pricing on the bill", () => {
  it("the view keeps the reference line, a 0 total, no yearly price", () => {
    const v = quoteView(launch)!;
    expect(v.launchFree).toBe(true);
    expect(v.pilotFree).toBe(false);
    expect(v.rows.map((r) => [r.name, r.amount])).toEqual([["Content studio Growth", "$349"]]);
    expect(v.total).toBe("$0");
    expect(v.annual).toBeNull();
  });

  it("a pilot that is free as a pilot reads as a pilot, not launch", () => {
    const v = quoteView({ ...launch, quote: { ...launch.quote, pilot_free: true, launch_free: false } })!;
    expect(v.pilotFree).toBe(true);
    expect(v.launchFree).toBe(false);
  });

  it("an older CIS without launch_free reads as charged", () => {
    const older = { ...launch.quote, monthly_total: "349" };
    delete older.launch_free;
    const v = quoteView({ ...launch, quote: older })!;
    expect(v.launchFree).toBe(false);
    expect(v.total).toBe("$349");
  });

  it("the card says Free at launch, the prices are reference prices, the total is 0", () => {
    const html = plain(renderToStaticMarkup(createElement(QuoteCard, { quote: quoteView(launch) })));
    expect(html).toContain('data-testid="quote-launch"');
    expect(html).toContain("Free at launch");
    expect(html).toContain("reference prices");
    expect(html).toContain("$349");
    expect(html).toMatch(/data-testid="quote-total"[^]*Monthly total[^]*\$0</);
    expect(html).not.toContain("Paid yearly");
    expect(html).not.toContain('data-testid="quote-pilot"');
  });

  it("the Dashboard's short form keeps the note without the long text", () => {
    const html = plain(renderToStaticMarkup(createElement(QuoteLines, { quote: quoteView(launch)!, compact: true })));
    expect(html).toContain("Free at launch");
    expect(html).not.toContain("reference prices");
  });

  it("the plan fee and the plan list say reference price while launch-free", () => {
    const v = quoteView(launch)!;
    expect(planFeeKey(v)).toBe("perMonthLaunch");
    expect(comparePlansKey(v)).toBe("comparePlansLaunch");
    expect(planFeeKey(null)).toBe("perMonth");
    expect(comparePlansKey(quoteView({ ...launch, quote: { ...launch.quote, launch_free: false } }))).toBe("comparePlans");
  });

  it("the amount due is only the overage CIS reports, as before", () => {
    expect(dueSoFar(launch).amount).toBe(0);
    expect(dueSoFar({ ...launch, overage_usd: "12.5" }).amount).toBe(12.5);
  });

  it("the plan fee tile says reference price, free at launch, only while launch free", () => {
    expect(planFeeSubKey(quoteView(launch))).toBe("planFeeSubLaunch");
    expect(planFeeSubKey(null)).toBe("planFeeSub");
    const charged = { ...launch, quote: { ...launch.quote!, launch_free: false, monthly_total: "349" } };
    expect(planFeeSubKey(quoteView(charged))).toBe("planFeeSub");
  });
});
