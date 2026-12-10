// e2e/unit/ux-journey.spec.ts — AA-1299: the pure parts of the UX measurement recorder (ux/journey.ts): the page path
// written to the result file carries no id or query string, an error is one short line, the walk count is bounded, the
// markdown summary reads the runs, and the result file has the shared format. No browser, no network:
// npx playwright test -c playwright.unit.config.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  UX_SCHEMA, allOk, markdown, pathOnly, runsWanted, shortError, writeResults, type UxFile, type UxJourney,
} from "../ux/journey";

const JOURNEY: UxJourney = {
  id: "crm.pipeline_trip",
  title: "CRM Home to a trip in the pipeline",
  app: "crm",
  role: "agency owner",
  identity: "E2E agency owner (synthetic agency)",
  start: "/home",
  end: "/pipeline/<id>",
  runs: [
    { ok: true, clicks: 3, fields: 0, ms: 6000, steps: [
      { name: "Home", clicks: 0, fields: 0, ms: 2000, path: "/home" },
      { name: "Open a trip", clicks: 1, fields: 0, ms: 4000, path: "/pipeline/<id>" },
    ] },
    { ok: true, clicks: 3, fields: 0, ms: 4000, steps: [
      { name: "Home", clicks: 0, fields: 0, ms: 1000, path: "/home" },
      { name: "Open a trip", clicks: 1, fields: 0, ms: 3000, path: "/pipeline/<id>" },
    ] },
  ],
};

test("a path keeps its words and drops ids and the query string", () => {
  expect(pathOnly("https://agency.example.test/pipeline/7f0c2d4e-1a2b-4c3d?tab=money#x")).toBe("/pipeline/<id>");
  expect(pathOnly("https://agency.example.test/portal/content/publish")).toBe("/portal/content/publish");
  expect(pathOnly("https://agency.example.test/trips/TC-000040/days")).toBe("/trips/<id>/days");
  expect(pathOnly("not a url")).toBe("");
});

test("an error is its first line, without colours, at most 300 characters", () => {
  const e = new Error(`\u001b[31mlocator.waitFor: Timeout 30000ms exceeded.\u001b[39m\nCall log:\n  - waiting for x`);
  expect(shortError(e)).toBe("locator.waitFor: Timeout 30000ms exceeded.");
  expect(shortError("x".repeat(400))).toHaveLength(300);
});

test("the walk count is 1 to 5, two by default", () => {
  const before = process.env.UX_RUNS;
  try {
    for (const [value, want] of [["", 2], ["3", 3], ["0", 2], ["9", 2], ["two", 2]] as const) {
      process.env.UX_RUNS = value;
      expect(runsWanted(), value).toBe(want);
    }
  } finally {
    if (before === undefined) delete process.env.UX_RUNS;
    else process.env.UX_RUNS = before;
  }
});

test("the summary gives the click count, the median time and each step's median", () => {
  const file: UxFile = {
    schema: UX_SCHEMA, repo: "AA-Partner", release: "0123456789abcdef", host: "https://agency.example.test",
    measured_at: "2026-12-10T00:00:00.000Z", runner: "local", journeys: [JOURNEY],
  };
  const md = markdown(file);
  expect(md).toContain("release 0123456789ab, local");
  expect(md).toContain("| CRM Home to a trip in the pipeline | agency owner | 2/2 | 3 | 0 | 5.0 | Home 1.5; Open a trip 3.5 |");
  const failed = { ...JOURNEY, runs: [{ ok: false, clicks: 0, fields: 0, ms: 0, steps: [], error: "no card" }] };
  expect(markdown({ ...file, journeys: [failed] })).toContain("| 0/1 | - | - | - | no card |");
  expect(allOk([JOURNEY])).toBe(true);
  expect(allOk([failed])).toBe(false);
});

test("the result file has the shared format and its markdown twin", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ux-journey-"));
  try {
    const out = writeResults(dir, "crm-pipeline-trip", "AA-Partner", "https://agency.example.test/home", [JOURNEY]);
    const back = JSON.parse(fs.readFileSync(path.join(dir, "crm-pipeline-trip.json"), "utf8"));
    expect(back.schema).toBe("ux-measure.v1");
    expect(back.host).toBe("https://agency.example.test");
    expect(back.journeys[0].runs).toHaveLength(2);
    expect(out.runner === "ci" || out.runner === "local").toBe(true);
    expect(fs.readFileSync(path.join(dir, "crm-pipeline-trip.md"), "utf8")).toContain("### UX measurement (AA-Partner");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
