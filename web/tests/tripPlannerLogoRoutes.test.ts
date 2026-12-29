// AA-1486: the two route handlers a logo goes through. The CRM page's BFF and the Content studio's own handler both
// pass a 600 KB file (base64 JSON) and answer 413 over the CRM API's 1 MiB; the studio's checks the role before CIS.
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANNER_LOGO_BODY_BYTES } from "@/lib/bff";
import { sessionCookie } from "@/lib/session";
import { fakeAccessToken, testConfig } from "./helpers";

const ORIGIN = "https://partner.example.test";
const studio = vi.hoisted(() => ({ role: "owner" }));
vi.mock("@/lib/studio/auth-server", async (orig) => {
  const real = await orig<typeof import("@/lib/studio/auth-server")>();
  const { requestConfig } = await import("@/lib/config");
  return {
    ...real,
    requireStudio: vi.fn(async (req: NextRequest) => ({
      ok: true, tenantId: "00000000-0000-4000-8000-0000000014a1", name: "Lantern Bay Trips", planTier: "starter",
      token: "studio-token", renewed: [], cfg: requestConfig(req),
    })),
  };
});
vi.mock("@/lib/studio/studioSession", async (orig) => ({
  ...(await orig<typeof import("@/lib/studio/studioSession")>()),
  studioClaims: () => ({ csr: studio.role }),
}));
const bff = await import("@/app/bff/[...path]/route");
const own = await import("@/app/api/studio/trip-planner/[[...path]]/route");

let cfg: ReturnType<typeof testConfig>;
let upstream: ReturnType<typeof vi.fn>;
beforeEach(() => {
  cfg = testConfig({ CIS_API_URL: "https://cis.example.test" });
  studio.role = "owner";
  upstream = vi.fn(async () => Response.json({ module: {} }));
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => { vi.unstubAllGlobals(); });

function request(path: string, method: string, body?: string) {
  const s = sessionCookie(cfg, { at: fakeAccessToken(), atExp: Math.floor(Date.now() / 1000) + 1200, iss: "i", sub: "sub-1", cid: "c", tid: "tenant-a" });
  const headers = new Headers({ host: "partner.example.test", origin: ORIGIN, cookie: `${s.name}=${s.value}` });
  if (body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`${ORIGIN}${path}`, { method, headers, body });
}
const at = (...path: string[]) => ({ params: Promise.resolve({ path }) });
const file = (bytes: number) => JSON.stringify({ image_base64: Buffer.alloc(bytes, 1).toString("base64") });
const sent = () => upstream.mock.calls.map(([url, init]) => [init.method, new URL(String(url)).pathname, init.body]);

describe("the CRM page's BFF", () => {
  it("passes a 600 KB file and refuses a body over the API's ceiling", async () => {
    const body = file(600 * 1024);
    const ok = await bff.PUT(request("/bff/trip-planner/logo", "PUT", body), at("trip-planner", "logo"));
    expect(ok.status).toBe(200);
    expect(sent()).toEqual([["PUT", "/crm/v1/trip-planner/logo", body]]);
    const big = await bff.PUT(request("/bff/trip-planner/logo", "PUT", file(PLANNER_LOGO_BODY_BYTES)), at("trip-planner", "logo"));
    expect([big.status, (await big.json()).detail]).toEqual([413, "body_too_large"]);
    const intro = await bff.PUT(request("/bff/trip-planner/intro", "PUT", body), at("trip-planner", "intro"));
    expect(intro.status).toBe(413); // the larger body is the logo's alone
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("passes the removal", async () => {
    const res = await bff.DELETE(request("/bff/trip-planner/logo", "DELETE"), at("trip-planner", "logo"));
    expect(res.status).toBe(200);
    expect(sent()).toEqual([["DELETE", "/crm/v1/trip-planner/logo", undefined]]);
  });
});

describe("the Content studio's handler", () => {
  it("sends the logo, its removal and the introduction to CIS with the studio token", async () => {
    upstream.mockImplementation(async () => Response.json({ active: true }));
    const body = file(600 * 1024);
    const put = await own.PUT(request("/api/studio/trip-planner/logo", "PUT", body), at("logo"));
    expect([put.status, await put.json()]).toEqual([200, { module: { active: true } }]);
    expect((await own.DELETE(request("/api/studio/trip-planner/logo", "DELETE"), at("logo"))).status).toBe(200);
    expect((await own.PUT(request("/api/studio/trip-planner/intro", "PUT", '{"intro_text":null}'), at("intro"))).status).toBe(200);
    expect(sent()).toEqual([
      ["PUT", "/v1/account/tripplanner/logo", body],
      ["DELETE", "/v1/account/tripplanner/logo", undefined],
      ["PUT", "/v1/account/tripplanner/intro", '{"intro_text":null}'],
    ]);
    expect(upstream.mock.calls.every(([, init]) => init.headers.Authorization === "Bearer studio-token")).toBe(true);
  });

  it("refuses an editor and a viewer before CIS, and a body over the ceiling", async () => {
    for (const role of ["editor", "viewer"]) {
      studio.role = role;
      for (const [method, path, body] of [["PUT", "logo", file(3)], ["DELETE", "logo", undefined], ["PUT", "intro", "{}"]] as const) {
        const handler = method === "PUT" ? own.PUT : own.DELETE;
        const res = await handler(request(`/api/studio/trip-planner/${path}`, method, body), at(path));
        expect([res.status, (await res.json()).detail]).toEqual([403, "role_forbidden"]);
      }
    }
    studio.role = "owner";
    const big = await own.PUT(request("/api/studio/trip-planner/logo", "PUT", file(PLANNER_LOGO_BODY_BYTES)), at("logo"));
    expect([big.status, (await big.json()).detail]).toEqual([413, "body_too_large"]);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("keeps CIS's refusal code, the logo store's 503 included", async () => {
    for (const [status, code] of [[422, "logo_unreadable"], [503, "logo_store_unavailable"]] as const) {
      upstream.mockResolvedValueOnce(Response.json({ detail: { detail: code } }, { status, headers: { "x-error-code": code } }));
      const res = await own.PUT(request("/api/studio/trip-planner/logo", "PUT", file(3)), at("logo"));
      expect([res.status, (await res.json()).detail]).toEqual([status, code]);
    }
  });
});
