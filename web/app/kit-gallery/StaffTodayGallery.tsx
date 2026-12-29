"use client";
// web/app/kit-gallery/StaffTodayGallery.tsx — AA-1340: the staff Today block with demo counts: the staff console has no
// signed-in visual run, so the gallery is where its layout is captured.
import { PageFrame } from "@/app/_kit";
import { StaffTodayView, type StaffTodayRead } from "@/components/staff/StaffToday";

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

export function StaffTodayGallery() {
  return (
    <PageFrame title="Today, staff view" description="Static demo data.">
      <StaffTodayView read={READ} onReload={() => {}} groups={["crm-ops", "crm-support"]} lang="en" locale="en-AU" />
    </PageFrame>
  );
}
