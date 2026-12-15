// web/tests/s313SiteIcon.test.ts — the smoke's site icon check (e2e/smoke-portal/icon.ts) on samples (lesson S255).
import { describe, expect, it } from "vitest";
import { iconProblem, iconUrl } from "../../e2e/smoke-portal/icon";

const PAGE = "https://agency.example.test/signed-out";

describe("site icon check", () => {
  it("reads the page's link, /favicon.ico only without one", () => {
    expect(iconUrl(["/icon.svg?v=1"], PAGE)).toBe("https://agency.example.test/icon.svg?v=1");
    expect(iconUrl([], PAGE)).toBe("https://agency.example.test/favicon.ico");
  });

  it("refuses a missing icon, a redirect to the sign-in and an HTML page", () => {
    expect(iconProblem(404, "text/html")).toBe("HTTP 404");
    expect(iconProblem(307, "text/html")).toBe("HTTP 307");
    expect(iconProblem(200, "text/html; charset=utf-8")).toContain("not an image");
  });

  it("passes an svg and an ico", () => {
    expect(iconProblem(200, "image/svg+xml")).toBeNull();
    expect(iconProblem(200, "image/x-icon")).toBeNull();
  });
});
