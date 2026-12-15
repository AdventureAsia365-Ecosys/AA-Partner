// web/tests/s313SignedGate.test.ts — GRD-15 (lesson S296): the signed-in visual run is red, not skipped, when the e2e user
// could not sign in or (once VISUAL_CRM_REQUIRED=1) opened no CRM page. The decision is e2e/visual/signed-gate.mjs.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PAGES, selectPages } from "../../e2e/visual/pages";
// @ts-expect-error -- a plain ES module without type declarations (it is run by node in the workflow)
import { isCrmPage, signedGate } from "../../e2e/visual/signed-gate.mjs";

const signed = (slugs: string) => selectPages(PAGES, { auth: "signed", slugs, gallery: false, selftest: false });
const row = (page: string, redirectedTo: string | null = null) => ({ page, redirectedTo });

describe("signed-in visual gate", () => {
  it("refuses a run where every CRM page skipped, once the CRM is required", () => {
    const rows = [row("pipeline", "/portal/dashboard"), row("aa-tariff", "/select-agency"), row("portal-tours")];
    const pages = signed("pipeline,aa-tariff,portal-tours");
    expect(signedGate(pages, rows, true).errors).toEqual([expect.stringContaining("none of the 2 CRM page(s) opened")]);
    const today = signedGate(pages, rows, false);
    expect(today.errors).toEqual([]);
    expect(today.warnings).toHaveLength(1);
  });

  it("refuses a run with no signed-in capture at all (no session), required or not", () => {
    expect(signedGate(signed("all"), [], false).errors).toHaveLength(1);
    expect(signedGate(signed("portal-tours"), [row("health")], false).errors).toHaveLength(1);
  });

  it("passes when CRM pages rendered, and when the run selected none", () => {
    const opened = [row("pipeline"), row("plan-ended", "/home"), row("portal-tours")];
    expect(signedGate(signed("pipeline,plan-ended,portal-tours"), opened, true)).toEqual({ errors: [], warnings: [] });
    expect(signedGate(signed("portal-tours"), [row("portal-tours")], true)).toEqual({ errors: [], warnings: [] });
    expect(signedGate([], [], true)).toEqual({ errors: [], warnings: [] });
  });

  it("counts the CRM pages, not the studio's or the 404 page", () => {
    const crm = PAGES.filter((p) => isCrmPage(p)).map((p) => p.slug);
    expect(crm).toContain("aa-tariff");
    expect(crm).not.toContain("not-found");
    expect(crm.some((s) => s.startsWith("portal-"))).toBe(false);
  });

  it("the deployed job runs the gate after the signed-in captures", () => {
    const yml = readFileSync(path.resolve(__dirname, "../../.github/workflows/visual.yml"), "utf8");
    const capture = yml.indexOf("- name: Capture the CRM and studio pages (signed in)");
    expect(capture).toBeGreaterThan(0);
    expect(yml.indexOf("run: node --experimental-strip-types --no-warnings visual/signed-gate.mjs")).toBeGreaterThan(capture);
    expect(yml).toContain("VISUAL_CRM_REQUIRED: ${{ vars.VISUAL_CRM_REQUIRED }}");
  });
});
