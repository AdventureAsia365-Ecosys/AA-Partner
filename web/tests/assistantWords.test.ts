// AA-704: the words, pages and links of the assistant's panel, against the API's own lists (api/app/assistant/*.py).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AI_NOTICE_MESSAGES } from "@/app/_kit/core/aiNotice.messages";
import { missingTranslations } from "@/app/_kit/core/i18n";
import { ROUTES } from "@/app/_kit/local/studio/portalNav";
import { ASSISTANT_STATES } from "@/app/kit-gallery/assistantStates";
import { LABELLED_KEYS, linkLabels, toolLabel } from "@/lib/assistant/labels";
import { askPage } from "@/lib/assistant/page";
import { appHref, helpHref, REFUSAL_CODES } from "@/lib/assistant/turn";
import { ASSISTANT_MESSAGES } from "@/lib/i18nAssistant";
import { ASSISTANT_STATES as CAPTURED } from "../../e2e/visual/pages";

const API = path.resolve(__dirname, "../../api/app/assistant");
const source = (file: string) => readFileSync(path.join(API, file), "utf8");
const block = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));
const TRIP = "00000000-0000-4000-8000-0000000704c1";

describe("the words", () => {
  it("exist in both languages and take the same values", () => {
    const { en, vi } = ASSISTANT_MESSAGES;
    expect(Object.keys(vi).sort()).toEqual(Object.keys(en).sort());
    expect(missingTranslations(ASSISTANT_MESSAGES)).toEqual([]);
    for (const k of Object.keys(en) as (keyof typeof en)[]) expect(typeof vi[k], k).toBe(typeof en[k]);
  });

  it("say how long questions are kept in the approved words, with the number of the setting", () => {
    const { en, vi } = ASSISTANT_MESSAGES;
    expect(vi.storage(90)).toBe("Câu hỏi và câu trả lời được lưu 90 ngày rồi tự xoá, trừ khi luật buộc giữ lâu hơn.");
    expect(en.storage(90)).toBe("Questions and answers are stored for 90 days and then deleted automatically, unless the law requires them to be kept longer.");
    for (const m of [en, vi]) {
      expect(m.storage(45)).toBe(m.storage(90).replace("90", "45"));
      // No other text of the panel makes a promise about storage or deletion.
      const rest = Object.entries(m).filter(([k, v]) => k !== "storage" && typeof v === "string").map(([, v]) => v).join("\n");
      expect(rest).not.toMatch(/retention|delet|stored|saved for|\bdays\b|xoá|xóa|lưu trữ|\d+ ngày/i);
    }
  });

  it("tell the person that they ask an AI system, in the approved words", () => {
    expect(AI_NOTICE_MESSAGES.vi.assistant).toBe("Bạn đang hỏi một hệ thống AI. Câu trả lời có thể sai; hãy kiểm lại trên trang được dẫn.");
  });

  it("cover every refusal, look-up and link key of the API", () => {
    const refusals = [...block(source("prompts.py"), "REFUSALS = {", "\n}").matchAll(/^ {4}"([a-z_]+)":/gm)].map((m) => m[1]);
    expect([...REFUSAL_CODES].sort()).toEqual(refusals.sort());
    const keys = [...block(source("links.py"), "PAGES: dict", "\n}").matchAll(/^ {4}"([a-z_.]+)": Page/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(20);
    expect([...LABELLED_KEYS].sort()).toEqual(keys.sort());
    const tools = [...block(source("links.py"), "OF_TOOL = {", "\n}").matchAll(/^ {4}"([a-z_]+)":/gm)].map((m) => m[1]);
    for (const tool of [...tools, "whoami"]) expect(toolLabel(tool), tool).toBe(`tool.${tool}`);
    expect(toolLabel("brand_new")).toBe("tool.other");
  });

  it("every page the API links to is one the panel opens", () => {
    const paths = [...block(source("links.py"), "PAGES: dict", "\n}").matchAll(/Page\("([^"]+)"/g)].map((m) => m[1]);
    for (const p of paths) {
      const href = p.replace("{trip}", TRIP).replace("{piece}", TRIP);
      expect(appHref(href)).toBe(href);
    }
  });

  it("names the page's own trip and numbers the other trips", () => {
    const trips = [TRIP, TRIP.replace("c1", "c2"), TRIP.replace("c1", "c3")].map((id) => ({ key: "crm.trip", href: `/pipeline/${id}` }));
    expect(linkLabels([...trips, { key: "x.new", href: "/home" }], TRIP)).toEqual([
      { from: "own", key: "link.trip" }, { from: "task", n: 1 }, { from: "task", n: 2 }, { from: "own", key: "link.page" },
    ]);
  });
});

describe("the trips of the next tasks", () => {
  // Tasks 1 = no trip, 2 and 3 = trip A, 4 = trip B: the API sends one link for A and one for B, without the task.
  const links = ["c2", "c3"].map((end) => ({ key: "crm.trip", href: `/pipeline/${TRIP.replace("c1", end)}` }));

  it("are numbered as trips and never named after a task's place in the list", () => {
    const labels = linkLabels(links, null);
    expect(labels).toEqual([{ from: "task", n: 1 }, { from: "task", n: 2 }]);
    const { en, vi } = ASSISTANT_MESSAGES;
    expect(labels.map((_, i) => en["link.taskTrip"](i + 1))).toEqual(["Trip 1 from your tasks", "Trip 2 from your tasks"]);
    expect([en, vi].map((m) => m["link.taskTrip"](1)).join("\n")).not.toMatch(/(task|công việc) \d/i);
  });
});

describe("the page of a question", () => {
  const keyOf = (area: "crm" | "studio", pathname: string) => askPage(area, pathname, "").key;

  it("is a key the API knows, else other", () => {
    expect([keyOf("crm", "/home"), keyOf("crm", "/aa-tariff"), keyOf("crm", "/settings/ai"), keyOf("crm", "/onboarding"), keyOf("crm", "/plan-ended")])
      .toEqual(["home", "aa-tariff", "settings", "onboarding", "other"]);
    const known = /"studio": frozenset\(\s*"([^"]+)"\s*"([^"]+)"/.exec(source("service.py"))!;
    const studioKeys = `${known[1]}${known[2]}`.trim().split(/\s+/);
    const seen = Object.values(ROUTES).map((r) => keyOf("studio", r.split("?")[0]));
    for (const k of seen) expect(studioKeys).toContain(k);
    expect(seen.slice(0, 3)).toEqual(["dashboard", "marketplace", "my-tours"]);
    expect(keyOf("studio", "/portal/new-page")).toBe("other");
  });

  it("carries an id only from the address of a trip or a piece", () => {
    expect(askPage("crm", `/pipeline/${TRIP.toUpperCase()}`, "")).toEqual({ area: "crm", key: "trip", trip_id: TRIP, piece_id: null });
    expect(askPage("crm", "/pipeline/new", `?piece=${TRIP}`)).toMatchObject({ key: "pipeline", trip_id: null, piece_id: null });
    expect(askPage("crm", `/clients/${TRIP}`, "")).toMatchObject({ key: "clients", trip_id: null });
    expect(askPage("studio", "/portal/content", "?piece=not-an-id")).toMatchObject({ piece_id: null });
    expect(askPage("studio", "/portal/tours", `?piece=${TRIP}`)).toMatchObject({ piece_id: null });
  });
});

describe("addresses", () => {
  it("opens a help topic where the Help page has it", () => {
    const help = readFileSync(path.resolve(__dirname, "../app/(crm)/help/page.tsx"), "utf8");
    for (const id of ["`using-${topic}`", "`new-${e.id}`", 'id="data"']) expect(help).toContain(id);
    expect([helpHref("web/help.vi#inbox"), helpHref("web/help.en#data"), helpHref("web/whats-new.en#tags"), helpHref("docs/guides/a.md#b"), helpHref(3)])
      .toEqual(["/help#using-inbox", "/help#data", "/help#new-tags", null, null]);
  });
});

it("the visual run captures every state of the gallery", () => {
  expect(Object.keys(ASSISTANT_STATES)).toEqual(CAPTURED);
});
