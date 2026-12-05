// AA-1201 (S304): the partner web's Web Vitals route and its wiring. The route checks the request is from its site,
// forwards the kit report as app "crm" with this site's origin and commit to the CIS ingest, and answers the browser
// 204 whatever happens; proxy.ts leaves the route out on every host; the root layout mounts the kit reporter on it.
// The kit logic itself (forwardBody, the queue, normalizeRoute) is tested in AA-CIS-App. Invented hosts only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FORWARD_MAX_BYTES } from "@/app/_kit/core/webVitals";
import { POST } from "@/app/web-vitals/route";
import { WEB_VITALS_PATH } from "@/lib/hosts";
import { config as proxyConfig } from "@/proxy";
import { testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const REPORT = { nav_id: "zzpageview0001", route: "/pipeline", device: "desktop", nav_type: "navigate",
  metrics: [{ name: "LCP", value: 1800, id: "v5-1-1" }] };

function post(body: string, headers: Record<string, string> = { origin: ORIGIN }) {
  const h = new Headers(headers);
  h.set("host", "partner.example.test");
  h.set("x-forwarded-proto", "https");
  return new NextRequest(`${ORIGIN}${WEB_VITALS_PATH}`, { method: "POST", headers: h, body });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  testConfig({ CIS_API_URL: "https://cis-api.example.test", GIT_SHA: "0123ABCD" });
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ stored: 1, sampled: true }), { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("web vitals route", () => {
  it("forwards a same-site report as crm with the site origin and commit, and answers 204", async () => {
    const res = await POST(post(JSON.stringify({ ...REPORT, app: "booking", origin: "https://zz.test" })));
    expect(res.status).toBe(204);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://cis-api.example.test/content/web-vitals/v1/samples");
    expect((init.headers as Record<string, string>)["X-Web-Vitals-App"]).toBe("crm");
    expect(JSON.parse(init.body as string)).toEqual({ app: "crm", origin: ORIGIN, build_sha: "0123abcd", ...REPORT });
  });

  it("forwards nothing for another site, still answering 204 (never a failed request on a page)", async () => {
    const res = await POST(post(JSON.stringify(REPORT), { origin: "https://evil.example.test" }));
    expect(res.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards a client-host report with the client host as the origin", async () => {
    const h = new Headers({ origin: "https://go.example.test", host: "go.example.test", "x-forwarded-proto": "https" });
    const res = await POST(new NextRequest(`https://go.example.test${WEB_VITALS_PATH}`,
      { method: "POST", headers: h, body: JSON.stringify(REPORT) }));
    expect(res.status).toBe(204);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string).origin).toBe("https://go.example.test");
  });

  it("answers 204 without forwarding a bad, oversized or unconfigured report", async () => {
    expect((await POST(post("not json"))).status).toBe(204);
    expect((await POST(post("x".repeat(20000)))).status).toBe(204);
    testConfig({ CIS_API_URL: "" });
    expect((await POST(post(JSON.stringify(REPORT)))).status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 204 without reading a body whose declared size is over the kit cap", async () => {
    const res = await POST(post(JSON.stringify(REPORT), { origin: ORIGIN, "content-length": String(FORWARD_MAX_BYTES + 1) }));
    expect(res.status).toBe(204);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 204 when CIS fails or is unreachable", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
    expect((await POST(post(JSON.stringify(REPORT)))).status).toBe(204);
    fetchMock.mockRejectedValueOnce(new Error("down"));
    expect((await POST(post(JSON.stringify(REPORT)))).status).toBe(204);
  });
});

describe("web vitals wiring", () => {
  it("is left out of the proxy on every host (the route checks the host itself)", () => {
    const matcher = new RegExp(`^${proxyConfig.matcher[0].replace("/(", "/(?:")}$`);
    expect(matcher.test(WEB_VITALS_PATH)).toBe(false);
    expect(matcher.test("/pipeline")).toBe(true);
  });

  it("mounts the kit reporter on the route in the root layout", () => {
    const layout = readFileSync(join(__dirname, "..", "app", "layout.tsx"), "utf8");
    expect(layout).toContain('import { WebVitalsReporter } from "./_kit/core/WebVitalsReporter";');
    expect(layout).toContain("<WebVitalsReporter endpoint={WEB_VITALS_PATH} />");
  });
});
