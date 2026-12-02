// AA-1222 — the relation search of the client profile (A-07). The S300 UI audit (CRM batch 3, X-3) found it sent
// `GET /bff/travelers?q=…`: the API refuses a term on GET (422 search_by_post, the term stays out of URLs), the page
// then showed an empty list, and "Add" was never reachable. These tests pin the POST body, the inline outcomes and a
// guard that no browser or server call puts a client search term in a travelers URL again.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { matchBff } from "@/lib/bff";
import { relationAddError, searchRelationCandidates, SEARCH_MAX } from "@/lib/clients";
import { t } from "@/lib/i18n";

const SELF = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("searchRelationCandidates", () => {
  it("sends the trimmed term in a POST body to travelers/search (allowed by the BFF)", async () => {
    const send = vi.fn(async () => ({ ok: true as const, data: { items: [{ traveler_id: OTHER, display_name: "Ben" }] } }));
    const out = await searchRelationCandidates(send, "  ben@example.test ", SELF);
    expect(send).toHaveBeenCalledWith("POST", "travelers/search", { q: "ben@example.test" });
    expect(matchBff("POST", "travelers/search")).not.toBeNull();
    expect(out).toEqual({ state: "found", items: [{ traveler_id: OTHER, display_name: "Ben" }] });
  });

  it("drops the client itself, and says 'none' when nothing else matches", async () => {
    const send = vi.fn(async () => ({ ok: true as const, data: { items: [{ traveler_id: SELF, display_name: "Anna" }] } }));
    expect(await searchRelationCandidates(send, "Anna", SELF)).toEqual({ state: "none" });
  });

  it("does not call the API for a blank term and caps the term at the API limit", async () => {
    const send = vi.fn(async () => ({ ok: true as const, data: { items: [] } }));
    expect(await searchRelationCandidates(send, "   ", SELF)).toEqual({ state: "idle" });
    expect(send).not.toHaveBeenCalled();
    await searchRelationCandidates(send, "x".repeat(SEARCH_MAX + 30), SELF);
    expect(send).toHaveBeenCalledWith("POST", "travelers/search", { q: "x".repeat(SEARCH_MAX) });
  });

  it("turns a failure into an inline message: 429 says wait, anything else says try again", async () => {
    const busy = vi.fn(async () => ({ ok: false as const, status: 429, detail: "rate_limited" }));
    const broken = vi.fn(async () => ({ ok: false as const, status: 422, detail: "invalid_query" }));
    expect(await searchRelationCandidates(busy, "Ben", SELF)).toEqual({ state: "error", message: "clients.relationSearchBusy" });
    expect(await searchRelationCandidates(broken, "Ben", SELF)).toEqual({ state: "error", message: "clients.relationSearchError" });
  });

  it("shows nothing while the session renews (the page is reloading)", async () => {
    const expired = vi.fn(async () => ({ ok: false as const, status: 401, detail: "session_expired", redirecting: true as const }));
    expect(await searchRelationCandidates(expired, "Ben", SELF)).toEqual({ state: "idle" });
  });
});

describe("relationAddError and the strings", () => {
  it("names an existing link on 409 and falls back to 'could not save'", () => {
    expect(relationAddError(409)).toBe("clients.relationExists");
    expect(relationAddError(429)).toBe("clients.relationSearchBusy");
    expect(relationAddError(422)).toBe("clients.error.save");
  });

  it("has every new string in English and Vietnamese", () => {
    for (const key of ["clients.relationSearchError", "clients.relationSearchBusy", "clients.relationPick", "clients.relationExists"] as const) {
      expect(t("en", key)).toBeTruthy();
      expect(t("vi", key)).toBeTruthy();
      expect(t("vi", key)).not.toBe(t("en", key));
    }
  });
});

// Guard: a client search term (a name, e-mail or phone) never goes in a travelers URL from the web app.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKIP_DIRS = new Set(["node_modules", ".next", "_kit"]);
const TERM_IN_URL = /["'`]travelers\?[^"'`]*\bq=/;

function sourceFiles(rel: string): string[] {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = path.join(rel, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...sourceFiles(child));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(child);
    }
  }
  return out;
}

it("the guard pattern catches the old call and accepts the POST", () => {
  expect(TERM_IN_URL.test('bffSend("GET", `travelers?q=${encodeURIComponent(x)}`)')).toBe(true);
  expect(TERM_IN_URL.test('send("POST", "travelers/search", { q })')).toBe(false);
});

it("no web source puts a search term in a travelers URL (search with POST travelers/search)", () => {
  const offenders = ["app", "components", "lib"]
    .flatMap(sourceFiles)
    .filter((rel) => TERM_IN_URL.test(fs.readFileSync(path.join(ROOT, rel), "utf8")));
  expect(offenders).toEqual([]);
});
