"use client";
// web/app/kit-gallery/StaffAssistantGallery.tsx — AA-704: the staff view of the assistant's use with demo numbers (invented
// agencies): the staff console has no signed-in visual run, so the gallery is where its layout is captured.
import { PageFrame } from "@/app/_kit";
import { AssistantUsageBoard } from "@/components/staff/AssistantUsageBoard";
import type { AssistantUsage, AssistantUsageRow } from "@/lib/staffAssistant";

const row = (n: number, agency_name: string, questions: number, answered: number, cost_usd: string): AssistantUsageRow => ({
  tenant_id: `demo-${n}`, agency_name, day: null, questions, answered, refused: 2, capped: 0,
  not_found: questions - answered - 3, failed: 1, unfinished: 0, cost_usd,
});

const USAGE: AssistantUsage = {
  month: "2026-12",
  by: "month",
  items: [
    row(1, "Brackenford Trails", 1284, 1190, "3.412000"),
    row(2, "Tidewater & Pine Journeys International", 212, 180, "0.604100"),
    row(3, "Quillfeather Travel", 9, 5, "0.020300"),
  ],
  total: { questions: 1505, cost_usd: "4.036400", reserved_usd: "0.000000", cap_usd: "10" },
  retention_days: 90,
  purge: {
    finished_at: "2026-12-28T18:00:09+00:00", status: "succeeded", dry_run: true, reason_code: null, retention_days: 90,
    due_count: 12, held_count: 2, deleted_count: 0, failed_count: 0,
  },
};

export function StaffAssistantGallery() {
  return (
    <PageFrame title="Assistant use, staff view" description="Static demo data.">
      <AssistantUsageBoard usage={USAGE} currentMonth="2026-12" lang="en" locale="en-AU" />
    </PageFrame>
  );
}
