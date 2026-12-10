// AA-942 (CRM-14): Settings > Data and privacy helpers (rule windows, counts, the typed erase confirmation, the
// offboarding step, the trip delete refusal), the BFF allow-list lines, and the EN/VI strings the page needs.
import { describe, expect, it } from "vitest";
import { matchBff } from "@/lib/bff";
import { fmt, MESSAGES, type MessageKey } from "@/lib/i18n";
import {
  ACCOUNTING_YEARS_FLOOR,
  accountingYears,
  confirmsErase,
  deleteBlockedNote,
  deleteRefusal,
  deletionReport,
  type Offboarding,
  offboardingRefusal,
  offboardingStep,
  type Rule,
  ruleWindow,
  totalCount,
} from "@/lib/lifecycle";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const SETTINGS = { trash_days: 7, auto_archive_months: 36 };

function rule(over: Partial<Rule>): Rule {
  return { code: "trash", window: "setting", amount: null, mechanism: "trash_purge", enforced_by: "crm_lifecycle", setting: "trash_days", ...over };
}

function off(over: Partial<Offboarding>): Offboarding {
  return {
    request_id: ID,
    status: "requested",
    dry_run_counts: {},
    export_waived: false,
    export_ready: false,
    export_expires_at: null,
    export_downloaded_at: null,
    executed_at: null,
    backup_purge_by: null,
    failure_class: null,
    created_at: "2026-10-24T00:00:00+00:00",
    ...over,
  };
}

describe("rule windows", () => {
  it("words the agency's own setting, fixed windows and the open-ended ones", () => {
    expect(ruleWindow(rule({}), SETTINGS, "en")).toBe("7 days (your setting)");
    expect(ruleWindow(rule({ setting: "auto_archive_months", code: "traveler_inactive" }), { ...SETTINGS, auto_archive_months: 24 }, "en")).toBe(
      "Archived after 24 months (your setting)",
    );
    expect(ruleWindow(rule({ window: "days", amount: 90, setting: null }), SETTINGS, "vi")).toBe("90 ngày");
    expect(ruleWindow(rule({ window: "months", amount: 12, setting: null }), SETTINGS, "en")).toBe("12 months");
    expect(ruleWindow(rule({ window: "until_deleted", setting: null }), SETTINGS, "en")).toBe("Until you delete it or leave");
    expect(ruleWindow(rule({ window: "with_parent", setting: null }), SETTINGS, "en")).toBe("With the record it belongs to");
  });

  it("has EN and VI words for every rule and mechanism the API returns", () => {
    const codes = [
      "traveler_pii", "traveler_inactive", "trips", "trip_stage_history", "documents", "consent", "trash",
      "form_submissions", "llm_calls", "audit_in_app", "audit_archive", "placeholder_map", "job_rows", "export_files",
      "erased_in_backups", "signed_agreements", "accounting_records",
    ];
    for (const lang of ["en", "vi"] as const) {
      for (const c of codes) expect(MESSAGES[lang][`data.rule.${c}` as MessageKey], c).toBeTruthy();
      for (const k of ["litigation", "regulator_request", "dispute", "insurance_claim", "other"]) {
        expect(MESSAGES[lang][`data.hold.reason.${k}` as MessageKey], k).toBeTruthy();
      }
      for (const k of ["trip", "traveler", "task", "note", "document"]) {
        expect(MESSAGES[lang][`data.trash.kind.${k}` as MessageKey], k).toBeTruthy();
      }
    }
  });
});

describe("offboarding", () => {
  it("counts the rows to remove, not the files or unlinked references", () => {
    expect(totalCount({ traveler: 2, trip: 1, document_object: 4, form_submission_unlinked: 3 })).toBe(3);
    expect(totalCount({})).toBe(0);
  });

  it("confirms only with the agency's own id", () => {
    expect(confirmsErase(` ${ID.toUpperCase()} `, ID)).toBe(true);
    expect(confirmsErase("delete", ID)).toBe(false);
    expect(confirmsErase("", "")).toBe(false);
  });

  it("walks request -> export -> confirm -> running -> done", () => {
    expect(offboardingStep(null)).toBe("request");
    expect(offboardingStep(off({ status: "cancelled" }))).toBe("request");
    expect(offboardingStep(off({}))).toBe("wait_export");
    expect(offboardingStep(off({ export_waived: true }))).toBe("confirm");
    expect(offboardingStep(off({ status: "export_ready", export_ready: true }))).toBe("confirm");
    expect(offboardingStep(off({ status: "erasing" }))).toBe("running");
    expect(offboardingStep(off({ status: "failed", failure_class: "legal_hold" }))).toBe("failed");
    expect(offboardingStep(off({ status: "erased" }))).toBe("done");
    // AA-967: confirmed with a cool-off: scheduled (the agency works on; Cancel stays open).
    const until = "2026-11-02T09:00:00+00:00";
    expect(offboardingStep(off({ status: "export_ready", export_ready: true, confirmed: true, erase_not_before: until }))).toBe("scheduled");
    expect(offboardingStep(off({ export_waived: true, confirmed: true, erase_not_before: until }))).toBe("scheduled");
  });

  it("reports the tables a deletion empties, largest first, without unlinks or kept evidence", () => {
    expect(deletionReport({ traveler: 2, trip: 5, consent: 0, signature_event_kept: 3, x_unlinked: 1 })).toEqual([
      { table: "trip", n: 5 },
      { table: "traveler", n: 2 },
    ]);
  });
});

describe("trip delete refusal", () => {
  it("names the blocker and points to Cancel trip; anything else is the generic error", () => {
    expect(deleteRefusal("has_money")).toBe("trip.blocked.has_money");
    expect(MESSAGES.en[deleteRefusal("has_money")]).toContain("Cancel the trip");
    expect(MESSAGES.vi[deleteRefusal("has_aa_line")]).toContain("huỷ chuyến");
    expect(deleteRefusal("legal_hold")).toBe("trip.blocked.legal_hold");
    expect(MESSAGES.vi[deleteRefusal("legal_hold")]).toContain("lưu giữ pháp lý");
    expect(deleteRefusal("not_your_trip")).toBe("trip.error");
    expect(deleteRefusal("has_supplier_bill")).toBe("trip.blocked.has_supplier_bill");
  });

  it("AA-1398: says why instead of Delete, cancel for an open trip, kept for a closed one", () => {
    expect(deleteBlockedNote(undefined, false)).toBeNull();
    expect(deleteBlockedNote([], true)).toBeNull();
    expect(deleteBlockedNote(["unknown_code"], false)).toBeNull();
    expect(deleteBlockedNote(["has_money", "has_aa_line"], false)).toBe("trip.blocked.has_money");
    expect(deleteBlockedNote(["has_supplier_bill"], true)).toBe("trip.kept.has_supplier_bill");
    for (const code of ["has_money", "has_commission", "has_supplier_bill"]) {
      for (const lang of ["en", "vi"] as const) {
        expect(fmt(MESSAGES[lang][deleteBlockedNote([code], false) as MessageKey], { years: 11 })).toMatch(/11 (years|năm)/);
        expect(fmt(MESSAGES[lang][deleteBlockedNote([code], true) as MessageKey], { years: 11 })).toMatch(/11 (years|năm)/);
      }
    }
    for (const code of ["has_signature", "has_aa_line"]) {
      expect(MESSAGES.en[deleteBlockedNote([code], true) as MessageKey]).toContain("closed trips");
      expect(MESSAGES.vi[deleteBlockedNote([code], true) as MessageKey]).toContain("đã đóng");
    }
  });
});

describe("offboarding with accounting records (AA-1398)", () => {
  it("words the refusals and the written notice in both languages", () => {
    expect(offboardingRefusal("accounting_export_required")).toBe("data.off.accountingWaive");
    expect(offboardingRefusal("accounting_export_not_downloaded")).toBe("data.off.accountingDownload");
    expect(offboardingRefusal("deletion_dry_run")).toBe("data.dryRun");
    expect(offboardingRefusal("teapot")).toBe("data.error");
    expect(offboardingRefusal("accounting_export_stale")).toBe("data.off.accountingStale");
    const keys = ["data.off.accounting", "data.off.accountingWaive", "data.off.accountingDownload", "data.off.accountingKept", "data.off.accountingStale"] as const;
    for (const key of keys) {
      expect(fmt(MESSAGES.en[key], { years: 12 })).toContain("12 years");
      expect(fmt(MESSAGES.vi[key], { years: 12 })).toContain("12 năm");
    }
  });

  it("names the years of the CRM setting, never a number of its own", () => {
    // Every accounting sentence takes {years} (crm.retention.accounting_years), so a changed setting reaches the words.
    const accountingKeys = Object.keys(MESSAGES.en).filter(
      (k) => /^(trip\.(blocked|kept)\.has_(money|commission|supplier_bill)|ledger\.error\.has_(supplier_bill|commission)|data\.off\.accounting|data\.how\.kept_with_trip_accounting)/.test(k),
    ) as MessageKey[];
    expect(accountingKeys.length).toBe(14);
    for (const key of accountingKeys) {
      for (const lang of ["en", "vi"] as const) {
        expect(MESSAGES[lang][key]).toContain("{years}");
        expect(MESSAGES[lang][key]).not.toMatch(/\b10 (years|năm)/);
      }
    }
    expect(accountingYears({ accounting_retention_years: 12 })).toBe(12);
    expect(accountingYears({ accounting_retention_years: 3 })).toBe(ACCOUNTING_YEARS_FLOOR); // never below the floor
    expect(accountingYears({ detail: "has_money" })).toBe(ACCOUNTING_YEARS_FLOOR); // an older API omits it
    expect(accountingYears(undefined)).toBe(ACCOUNTING_YEARS_FLOOR);
  });
});

describe("BFF allow-list", () => {
  it("forwards the lifecycle routes with the agency and nothing more", () => {
    const allowed: [string, string][] = [
      ["GET", "lifecycle"],
      ["PATCH", "lifecycle/settings"],
      ["POST", "lifecycle/holds"],
      ["POST", `lifecycle/holds/${ID}/release`],
      ["GET", "trash"],
      ["POST", `trash/trip/${ID}/restore`],
      ["POST", `trash/document/${ID}/restore`],
      ["DELETE", `trips/${ID}`],
      ["DELETE", `travelers/${ID}`],
      ["DELETE", `tasks/${ID}`],
      ["DELETE", `notes/${ID}`],
      ["POST", `travelers/${ID}/archive`],
      ["POST", `travelers/${ID}/unarchive`],
      ["POST", `travelers/${ID}/erasure`],
      ["GET", "lifecycle/offboarding"],
      ["POST", "lifecycle/offboarding"],
      ["POST", `lifecycle/offboarding/${ID}/cancel`],
      ["POST", `lifecycle/offboarding/${ID}/erase`],
      ["GET", `lifecycle/offboarding/${ID}/export`],
    ];
    for (const [method, path] of allowed) {
      const route = matchBff(method, path);
      expect(route?.tenant, `${method} ${path}`).toBe(true);
    }
    for (const [method, path] of [
      ["POST", `trash/audit_event/${ID}/restore`],
      ["DELETE", `trash/trip/${ID}`],
      ["DELETE", "lifecycle/holds"],
      ["POST", `lifecycle/offboarding/${ID}/download`],
      ["DELETE", `travelers/${ID}/erasure`],
      ["PATCH", "lifecycle"],
    ] as const) {
      expect(matchBff(method, path), `${method} ${path}`).toBeNull();
    }
  });
});
