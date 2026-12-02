// AA-1221 (S300 UI audit P0-11 "0 empty copy keys", batch 6 X-1, batch 7 trash "UNDEFINED"): codes the API sends and
// the web turns into copy keys at run time. Every code of the API's own registries has an English and a Vietnamese
// message, so a new code without copy turns CI red; at run time an unknown code reads as a visible fallback, never
// blank text. The registries are read from the API source of this repo (api/app/mail/senders.py,
// api/app/lifecycle/trash.py), so the test follows them without a hand list.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { trashKindLabel } from "@/components/settings/DataLifecycleView";
import { MESSAGES } from "@/lib/i18n";
import { senderLabel } from "@/lib/mail";
import { plainError } from "@/app/(studio)/portal/_components/studioError";

const API = path.resolve(__dirname, "..", "..", "api", "app");

function senderRows(): { path: string; recipient: string; via: string }[] {
  const src = readFileSync(path.join(API, "mail", "senders.py"), "utf8");
  const rows = [...src.matchAll(/SenderRow\("([a-z_]+)", "[a-z_]+", "([a-z_]+)", "([a-z_]+)", "[a-z._]+"\)/g)];
  return rows.map((m) => ({ path: m[1], recipient: m[2], via: m[3] }));
}

function trashKinds(): string[] {
  const src = readFileSync(path.join(API, "lifecycle", "trash.py"), "utf8");
  const block = src.slice(src.indexOf("KINDS: dict[str, Kind] = {"), src.indexOf("}\n", src.indexOf("KINDS: dict[str, Kind] = {")));
  return [...block.matchAll(/^\s+"([a-z_]+)": Kind\(/gm)].map((m) => m[1]);
}

function missing(keys: string[]): string[] {
  const out: string[] = [];
  for (const lang of ["en", "vi"] as const) {
    const table = MESSAGES[lang] as Record<string, string | undefined>;
    for (const k of keys) if (!table[k]?.trim()) out.push(`${lang}.${k}`);
  }
  return out;
}

describe("Settings > Mailbox 'Who sends what'", () => {
  it("reads the API's sender table (sanity: the parser finds its rows)", () => {
    const rows = senderRows();
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.map((r) => r.path)).toContain("client_message");
  });

  it("has an English and a Vietnamese message for every path, recipient and channel the API sends", () => {
    const keys = senderRows().flatMap((r) => [
      `mail.senders.path.${r.path}`,
      `mail.senders.to.${r.recipient}`,
      `mail.senders.via.${r.via}`,
    ]);
    expect(missing([...new Set(keys)])).toEqual([]);
  });

  it("shows 'Other notice' for a code with no copy, never blank text", () => {
    expect(senderLabel("en", "path", "client_message")).toBe("Messages to clients");
    expect(senderLabel("en", "path", "a_code_from_the_future")).toBe("Other notice");
    expect(senderLabel("vi", "via", "a_code_from_the_future")).toBe("Thông báo khác");
  });
});

describe("Settings > Data and privacy trash", () => {
  it("has an English and a Vietnamese word for every trash kind of the API", () => {
    const kinds = trashKinds();
    expect(kinds).toContain("booking_line");
    expect(missing(kinds.map((k) => `data.trash.kind.${k}`))).toEqual([]);
  });

  it("shows 'Other item' for a kind with no copy (was 'UNDEFINED')", () => {
    expect(trashKindLabel("en", "agency_supplier")).toBe("Supplier");
    expect(trashKindLabel("en", "a_kind_from_the_future")).toBe("Other item");
  });
});

describe("studio errors (audit B3-4)", () => {
  it("never shows a bare API code as the sentence", () => {
    expect(plainError(new Error("internal"), "Could not load the members.", "en")).toBe("Could not load the members.");
    expect(plainError(new Error("studio_role_forbidden"), "Fallback.", "en")).toBe("Fallback.");
    expect(plainError(new Error("Quota reached."), "Fallback.", "en")).toBe("Quota reached.");
  });
});
