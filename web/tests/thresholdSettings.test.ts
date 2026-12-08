// AA-1341: the CRM thresholds the pages show come from the API (settings, or the crm-012 gate), never a copy in page
// code: the pipeline's Stage 2 gate, the morning e-mail hour, and a guard that the copy keeps no fixed numbers.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/lib/i18n";
import { reachesGate, stage2Gate } from "@/lib/pipeline";
import { digestTime } from "@/lib/workflows";

describe("thresholds from the API", () => {
  it("reads the Stage 2 gate from the board or the trip", () => {
    expect(stage2Gate({ stage2_gate: 70 })).toBe(70);
    expect(stage2Gate({})).toBeNull();
    expect(stage2Gate(null)).toBeNull();
    expect(reachesGate(70, 70)).toBe(true);
    expect(reachesGate(69, 70)).toBe(false);
    expect(reachesGate(100, null)).toBe(false); // unknown gate: no green
    expect(reachesGate(undefined, 70)).toBe(false);
  });

  it("words the morning e-mail hour", () => {
    expect(digestTime(7)).toBe("07:00");
    expect(digestTime(18)).toBe("18:00");
    expect(digestTime(undefined)).toBeNull();
    expect(digestTime(24)).toBeNull();
  });

  it("keeps the old fixed numbers out of the copy", () => {
    const en = MESSAGES.en as Record<string, string>;
    const vi = MESSAGES.vi as Record<string, string>;
    for (const dict of [en, vi]) {
      expect(dict["reports.open.help"]).toContain("{days}");
      expect(dict["info.gateNote"]).toContain("{n}");
      expect(dict["gate.body.stage2"]).toContain("{gate}");
      expect(dict["duty.reveal.reasonRequired"]).toContain("{n}");
      expect(dict["tasks.digestHint"]).toContain("{time}");
      expect(dict["staff.ops.subtitle"]).toContain("{days}");
      expect(dict["staff.breakglass.help"]).toContain("{min}");
      expect(dict["task.reply_inquiry"]).not.toMatch(/\d/);
    }
  });

  it("leaves no threshold constant in the page code", () => {
    const root = join(__dirname, "..");
    const files = [
      "lib/pipeline.ts",
      "lib/duty.ts",
      "lib/travelOps.ts",
      "lib/staffConsole.ts",
      "components/pipeline/BoardView.tsx",
      "components/pipeline/TravellerInfoPanel.tsx",
      "components/duty/ReachList.tsx",
      "components/staff/OpsBoard.tsx",
      "components/staff/BreakglassStart.tsx",
      "app/(crm)/travelling/page.tsx",
      "app/staff/(console)/ops/page.tsx",
    ];
    const banned = /\b(STAGE2_GATE|REASON_THRESHOLD|MANIFEST_REASON_THRESHOLD|WINDOWS|BOARD_WINDOWS|BOARD_DEFAULT_DAYS|BREAKGLASS_MINUTES_(MIN|MAX))\b/;
    for (const f of files) expect(readFileSync(join(root, f), "utf8"), f).not.toMatch(banned);
  });
});
