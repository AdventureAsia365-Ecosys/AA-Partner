"use client";
// web/app/kit-gallery/StaffTodayGallery.tsx — AA-1340: the staff Today block with demo counts: the staff console has no
// signed-in visual run, so the gallery is where its layout is captured.
// AA-1390: with demo counts of CIS (one queue without a number) and Booking (its last counts, not refreshed); and the
// console frame with its Apps menu open.
import { useEffect } from "react";
import { PageFrame } from "@/app/_kit";
import { StaffShell } from "@/app/_kit/local/StaffShell";
import { StaffAppsMenu } from "@/components/staff/StaffAppsMenu";
import { StaffPeersContext, type StaffPeersValue } from "@/components/staff/StaffPeers";
import { StaffTodayView, type StaffTodayRead } from "@/components/staff/StaffToday";
import { dictionary } from "@/lib/i18n";

const AT = "2026-12-28T02:00:00+00:00";
const row = (id: string, band: string, count: number, href: string, oldest_at: string | null, due_at: string | null) =>
  ({ id, kind: "queue" as const, band, count, href, oldest_at, due_at });

const READ: StaffTodayRead = {
  state: "ok",
  settledAt: Date.parse(AT),
  answer: {
    contract: "crm.staff_today.v1",
    generated_at: AT,
    rows: [
      row("releases.missing", "late", 4, "/staff/ops?view=missing", null, "2026-12-23"),
      row("extra_nights", "do", 2, "/staff/ops#extra-nights", "2026-12-26T02:00:00+00:00", null),
      row("releases.withdrawn", "watch", 1, "/staff/ops?view=withdrawn", "2026-12-20T02:00:00+00:00", null),
      row("support.waiting", "do", 1, "/staff/support", "2026-12-27T20:00:00+00:00", "2027-01-04T02:00:00+00:00"),
      row("sessions.mine", "do", 0, "/staff/support", null, null),
    ],
  },
};

const queue = (key: string, band: string, counted: number | null) =>
  ({ key, band, counted, late: null, due_today: null, available: counted !== null });

const PEERS: StaffPeersValue = {
  hosts: { cis: "https://cis.example.test", booking: "https://booking.example.test" },
  ask: () => {},
  reload: () => {},
  read: {
    isError: false,
    isFetching: false,
    data: {
      peers: [
        { app: "cis", state: "ok", checked_at: AT, age_s: 0, queues: [queue("settings_to_approve", "decide", 2), queue("review_waiting", "decide", 14)] },
        {
          app: "booking", state: "stale", checked_at: "2026-12-28T01:51:00+00:00", age_s: 540,
          queues: [queue("supplier_bills_overdue", "late", 3), queue("agency_payments_to_approve", "decide", null)],
        },
      ],
    },
  },
};

const today = <StaffTodayView read={READ} onReload={() => {}} groups={["crm-ops", "crm-support"]} lang="en" locale="en-AU" />;

/** The staff console's frame with the Apps menu open: the button is pressed, so the panel is placed as on the console. */
export function StaffAppsGallery() {
  useEffect(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="staff-apps"]');
    if (button?.getAttribute("aria-expanded") === "false") button.click();
  }, []);
  return (
    <StaffPeersContext.Provider value={PEERS}>
      <StaffShell dict={dictionary("en")} groups={["crm-ops", "crm-support"]} locale="en-AU" environment="dev" appsMenu={<StaffAppsMenu lang="en" />}>
        {today}
      </StaffShell>
    </StaffPeersContext.Provider>
  );
}

export function StaffTodayGallery() {
  return (
    <PageFrame title="Today, staff view" description="Static demo data.">
      <StaffPeersContext.Provider value={PEERS}>{today}</StaffPeersContext.Provider>
    </PageFrame>
  );
}
