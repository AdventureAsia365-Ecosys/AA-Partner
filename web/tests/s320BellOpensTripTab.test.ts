// S320 — a bell line opens the trip page on the tab that shows its notice (AA-1329 five tabs), not always Overview:
// the E2E pipeline run found "AA updated the price" leading to Overview while the notice sits on the Quote tab's
// builder row. Every event the CRM API writes to the bell is mapped. Invented ids only.
import { describe, expect, it } from "vitest";
import { bellHref, bellTab } from "@/lib/bell";

const TRIP = "00000000-0000-4000-8000-000000000320";

// The bell event names the API writes (api/app: proposal.*, booking.*, invoice.*), each with the tab of its notice.
const EVENTS: [string, string][] = [
  ["proposal.viewed", "quote"],
  ["proposal.option_chosen", "quote"],
  ["proposal.rehold", "quote"],
  ["proposal.hold_placed", "quote"],
  ["proposal.hold_failed", "quote"],
  ["proposal.change_requested", "quote"],
  ["proposal.accepted", "quote"],
  ["proposal.terms_reaccepted", "quote"],
  ["proposal.option_sold_out", "quote"],
  ["proposal.booking_unavailable", "quote"],
  ["proposal.recheck_refused", "quote"],
  ["proposal.nudge_due", "quote"],
  ["proposal.aa_final_quote", "quote"],
  ["booking.aa_final_price", "bookings"],
  ["booking.aa_price_option_withdrawn", "bookings"],
  ["booking.aa_free_cancel", "bookings"],
  ["invoice.overdue", "money"],
  ["invoice.payment_claimed", "money"],
  ["invoice.reheld", "money"],
  ["invoice.unfulfillable", "money"],
];

describe("bellTab / bellHref", () => {
  it.each(EVENTS)("%s opens the %s tab", (name, tab) => {
    expect(bellTab(name)).toBe(tab);
    expect(bellHref({ trip_id: TRIP, name })).toBe(`/pipeline/${TRIP}?tab=${tab}`);
  });

  it("an unknown or bare event opens Overview (the bare address)", () => {
    expect(bellTab("something.new")).toBe("overview");
    expect(bellTab("viewed")).toBe("overview");
    expect(bellHref({ trip_id: TRIP, name: "viewed" })).toBe(`/pipeline/${TRIP}`);
  });
});
