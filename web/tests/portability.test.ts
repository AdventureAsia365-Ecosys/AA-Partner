// AA-967 (CRM-35, Module 18): Settings > Data and privacy, exports and the data-request log — the pure helpers, the
// BFF allow-list lines, and the EN/VI words for every code the API returns.
import { describe, expect, it } from "vitest";
import { matchBff } from "@/lib/bff";
import { MESSAGES, type MessageKey } from "@/lib/i18n";
import {
  addDays,
  type DataExport,
  erasedCount,
  erasureLines,
  erasureRefusal,
  exportFileName,
  formatBytes,
  progressPercent,
  shortDigest,
  statusTone,
} from "@/lib/portability";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function exp(over: Partial<DataExport>): DataExport {
  return {
    export_id: ID,
    scope: "tenant",
    subject_id: ID,
    status: "building",
    schema_version: 1,
    progress: { done: 3, total: 12 },
    rows: 0,
    tables: 0,
    documents_included: 0,
    documents_skipped: 0,
    size_bytes: null,
    content_sha256: null,
    created_at: "2026-10-30T09:00:00+00:00",
    completed_at: null,
    expires_at: null,
    downloaded_at: null,
    download_count: 0,
    failure_class: null,
    data_request_id: null,
    ...over,
  };
}

describe("exports", () => {
  it("shows progress, size, the short checksum and the file name", () => {
    expect(progressPercent(exp({}))).toBe(25);
    expect(progressPercent(exp({ progress: { done: 0, total: 0 } }))).toBe(0);
    expect(progressPercent(exp({ status: "ready" }))).toBe(100);
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(null)).toBe("–");
    expect(shortDigest("ab".repeat(32))).toBe("abab abab abab abab");
    expect(exportFileName(exp({ scope: "traveler" }))).toBe("crm-export-traveler-0f8fad5b.zip");
    expect(statusTone("ready")).toBe("success");
    expect(statusTone("open", true)).toBe("danger");
    expect(statusTone("cancelled")).toBe("neutral");
  });
});

describe("client erasure", () => {
  it("counts what goes, names what stays and why, and maps refusals", () => {
    const counts = { traveler: 1, consent: 2, document_object: 3, signature_event_kept: 2, referrer_unlinked: 1, kept_trips: 2, kept_trips_shared: 1, kept_vouchers: 4 };
    expect(erasedCount(counts)).toBe(3); // the kept_* counts of what stays are not erased records
    const kept_trips = [
      { trip_id: ID, shared: false, codes: ["has_money"] },
      { trip_id: ID, shared: true, codes: ["has_signature"] },
    ];
    const accounting = { codes: ["has_money"], trips: 1, vouchers_kept: 4, text_kept: ["invoice.memo"], years: 12 };
    const exceptions = ["signed_agreements_claim_period", "closed_trip_kept", "accounting_records", "shared_trip_content", "future_code"];
    const lines = erasureLines({ traveler_id: ID, dry_run: true, counts, kept: { signature_event: 2 }, kept_trips, accounting, exceptions, exports_withdrawn: 1 }, "en");
    expect(lines[0]).toContain("3 records");
    expect(lines.some((l) => l.includes("2 signed records"))).toBe(true);
    expect(lines.some((l) => l.includes("2 closed trips stay without the client"))).toBe(true);
    expect(lines.some((l) => l.includes("Accounting records stay 12 years") && l.includes("numbered invoices"))).toBe(true);
    expect(lines.some((l) => l.includes("1 kept trips have other travellers"))).toBe(true);
    // AA-1398 review: a shared trip names every trip-level kind that stays (tickets and other documents, the title,
    // tasks, day notes...), and the kept-trip line no longer claims everything about the client is erased.
    const shared = lines.find((l) => l.includes("have other travellers")) ?? "";
    for (const kind of ["trip title", "tasks", "messages", "tickets", "visa letters", "proposal text", "day notes", "forms"]) {
      expect(shared, kind).toContain(kind);
    }
    expect(lines.some((l) => l.includes("on a trip they travelled alone"))).toBe(true);
    expect(MESSAGES.en["data.era.exception.closed_trip_kept"]).not.toContain("What was written about the client on them is erased");
    expect(MESSAGES.vi["data.era.exception.shared_trip_content"]).toContain("vé");
    expect(lines.some((l) => l.includes("future_code"))).toBe(false);
    expect(lines.some((l) => l.includes("1 exports"))).toBe(true);
    // A kept trip held by a signature only, no evidence of the client: the trip line, never "signed records".
    const signedOnly = erasureLines(
      { traveler_id: ID, dry_run: true, counts: { traveler: 1, kept_trips: 1 }, kept: {}, kept_trips: [kept_trips[1]], accounting: null, exceptions: ["closed_trip_kept", "shared_trip_content"], exports_withdrawn: 0 },
      "vi",
    );
    expect(signedOnly.some((l) => l.includes("1 chuyến đã đóng"))).toBe(true);
    expect(signedOnly.some((l) => l.includes("bản ghi đã ký"))).toBe(false);
    expect(erasureRefusal("traveler_on_trip")).toBe("data.era.refused.traveler_on_trip");
    // AA-1398 (crm-101): CRM12 refuses only an open trip or a closed trip with nothing to keep: the words name the
    // actions that unblock it (finish or cancel, Delete trip, Remove from trip), no longer "a cancelled trip counts".
    const onTrip = MESSAGES.en["data.era.refused.traveler_on_trip"];
    expect(onTrip).toContain(MESSAGES.en["trip.delete"]);
    expect(onTrip).toContain(MESSAGES.en["trip.removeTraveller"]);
    expect(onTrip).toContain("open trip");
    expect(onTrip).not.toMatch(/cancelled trip counts/i);
    const onTripVi = MESSAGES.vi["data.era.refused.traveler_on_trip"];
    expect(onTripVi).toContain(MESSAGES.vi["trip.delete"]);
    expect(onTripVi).toContain(MESSAGES.vi["trip.removeTraveller"]);
    expect(onTripVi).not.toContain("chuyến đã huỷ vẫn tính");
    expect(erasureRefusal("data_request_closed")).toBe("data.era.refused.data_request_closed");
    expect(erasureRefusal("other")).toBeNull();
    expect(addDays("2026-10-01", 30)).toBe("2026-10-31");
    expect(addDays("2026-10-01", 92)).toBe("2027-01-01");
  });
});

describe("words", () => {
  it("has EN and VI words for every kind, channel, status and outcome the API returns", () => {
    const keys = [
      ...["access", "portability", "erasure", "rectification", "restriction", "objection", "other"].map((k) => `data.req.kind.${k}`),
      ...["email", "phone", "in_person", "post", "client_portal", "aa_forwarded", "other"].map((k) => `data.req.channel.${k}`),
      ...["open", "extended", "done", "refused", "withdrawn"].map((k) => `data.req.status.${k}`),
      ...["fulfilled", "partly_fulfilled", "no_data", "identity_not_verified", "exempt", "manifestly_unfounded", "withdrawn_by_subject"].map(
        (k) => `data.req.outcome.${k}`,
      ),
      ...["queued", "building", "ready", "failed", "cancelled", "expired"].map((k) => `data.exp.status.${k}`),
      ...["tenant", "traveler"].map((k) => `data.exp.scope.${k}`),
      "data.era.exception.signed_agreements_claim_period",
      "data.era.exception.accounting_records",
      "data.era.exception.closed_trip_kept",
      "data.era.exception.shared_trip_content",
      "docs.accountingVoucher",
      "data.off.scheduled",
      "data.off.coolOff",
    ];
    for (const lang of ["en", "vi"] as const) {
      for (const k of keys) expect(MESSAGES[lang][k as MessageKey], `${lang} ${k}`).toBeTruthy();
    }
    expect(MESSAGES.en["data.exp.help"]).toContain("{minutes}");
    expect(MESSAGES.vi["data.exp.help"]).toContain("{days}");
  });
});

describe("BFF allow-list", () => {
  it("forwards the export and request routes with the agency, and nothing else under data/", () => {
    for (const [method, path] of [
      ["GET", "data/exports"],
      ["POST", "data/exports"],
      ["POST", `data/exports/${ID}/link`],
      ["GET", `data/exports/${ID}/download`],
      ["GET", "data/requests"],
      ["POST", "data/requests"],
      ["POST", `data/requests/${ID}/extend`],
      ["POST", `data/requests/${ID}/close`],
    ] as const) {
      expect(matchBff(method, path)?.tenant, `${method} ${path}`).toBe(true);
    }
    for (const [method, path] of [
      ["DELETE", `data/exports/${ID}`],
      ["POST", `data/exports/${ID}/download`],
      ["GET", "data/exports/x/download"],
      ["DELETE", `data/requests/${ID}`],
      ["PATCH", `data/requests/${ID}`],
    ] as const) {
      expect(matchBff(method, path), `${method} ${path}`).toBeNull();
    }
  });
});
