// e2e/tests/client-relation.spec.ts — AA-1222 on Dev: link two clients from the client profile (A-07 Relationships).
// The S300 UI audit found the relation search sent `GET /bff/travelers?q=…`, which the API refuses (422
// search_by_post), so the picker never appeared and "Add" was unreachable. This spec:
//   1. creates two invented clients (names "E2E Relation …", e-mails @example.test) through the signed-in page's BFF;
//   2. on client A's profile, a search for an unknown e-mail shows "No client matches" (not a silent empty box);
//   3. a search for client B's exact e-mail goes as POST /bff/travelers/search (no term in any URL), the picker
//      offers B, "Add" links them, and the relation shows on both profiles (the API writes the inverse, R7);
//   4. a second "Add" of the same pair shows the inline "already related" message;
//   5. removes the relation and moves both invented clients to the trash.
// Environment: as slice1.spec.ts (E2ECRM, E2ECRMPARTNER, E2ECRMEMAIL, E2ECRMPASSWORD, E2ECRMTOTP).
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import { landOnPartner, signIn } from "../helpers/signin";

const env = (name: string) => (process.env[name] ?? "").trim().replace(/\/+$/, "");
const PARTNER = env("E2ECRMPARTNER");
const EMAIL = env("E2ECRMEMAIL");
const PASSWORD = (process.env.E2ECRMPASSWORD ?? "").trim();
const TOTP_SECRET = (process.env.E2ECRMTOTP ?? "").trim();
const SHOTS = "results";
const RUN = Date.now().toString(36);

type Answer = { status: number; body: unknown };

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/client-relation-${name}.png`, fullPage: true });
}

/** A same-origin call of the CRM web's BFF from the signed-in page (the browser's own cookies and Origin). */
async function bff(page: Page, method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<Answer> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(`/bff/${path}`, {
        method,
        headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "same-origin",
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { method, path, body },
  );
}

async function createClient(page: Page, name: string, email: string): Promise<string> {
  const res = await bff(page, "POST", "travelers", { display_name: name, email });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return (res.body as { traveler_id: string }).traveler_id;
}

async function search(page: Page, term: string) {
  const relations = page.getByTestId("client-relations");
  await relations.getByTestId("client-relation-query").fill(term);
  const answer = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/bff/travelers/search",
    { timeout: 20_000 },
  );
  await relations.getByTestId("client-relation-find").click();
  return answer;
}

test.describe("AA-1222 add a relationship on Dev", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: run through e2e-dev.yml");
  test.setTimeout(240_000);
  test.beforeAll(() => {
    for (const [k, v] of Object.entries({ PARTNER, EMAIL })) {
      if (!v) throw new Error(`missing ${k}`);
    }
    if (!PARTNER.startsWith("https://")) throw new Error("origins must be https");
  });

  test("search by POST, pick, add, see it on both profiles, refuse a duplicate", async ({ page }) => {
    const termInUrl: string[] = [];
    page.on("request", (r) => {
      const url = new URL(r.url());
      if (url.pathname.startsWith("/bff/travelers") && url.searchParams.has("q")) termInUrl.push(url.pathname);
    });

    await page.goto(`${PARTNER}/clients`);
    await signIn(page, { email: EMAIL, password: PASSWORD || undefined, totpSecret: TOTP_SECRET || undefined });
    await landOnPartner(page, PARTNER);
    await page.setViewportSize({ width: 1440, height: 900 });

    const emailB = `relation-b.${RUN}@example.test`;
    const a = await createClient(page, `E2E Relation Anna ${RUN}`, `relation-a.${RUN}@example.test`);
    const b = await createClient(page, `E2E Relation Ben ${RUN}`, emailB);
    let relationId: string | null = null;
    try {
      await page.goto(`${PARTNER}/clients/${a}?tab=relations`); // AA-1337: the record is in tabs
      await expect(page.getByTestId("client-relations")).toBeVisible({ timeout: 15_000 });

      // An unknown e-mail: the answer is "No client matches", next to the box.
      expect((await search(page, `nobody.${RUN}@example.test`)).status()).toBe(200);
      await expect(page.getByTestId("client-relation-none")).toBeVisible();
      await shot(page, "01-no-match");

      // Client B by exact e-mail: picked (the only match), linked as a sibling.
      expect((await search(page, emailB)).status()).toBe(200);
      const relations = page.getByTestId("client-relations");
      await expect(relations.getByTestId("client-relation-pick")).toHaveValue(b);
      await relations.getByTestId("client-relation-kind").selectOption("sibling");
      await shot(page, "02-picked");
      await relations.getByTestId("client-relation-add").click();
      await expect(relations.getByRole("link", { name: `E2E Relation Ben ${RUN}` })).toBeVisible({ timeout: 20_000 });
      await shot(page, "03-added");

      // The inverse on B's profile (R7).
      await page.goto(`${PARTNER}/clients/${b}?tab=relations`);
      await expect(page.getByTestId("client-relations").getByRole("link", { name: `E2E Relation Anna ${RUN}` })).toBeVisible({
        timeout: 15_000,
      });

      // The same pair again: an inline "already related" message, not a generic error at the top.
      expect((await search(page, `relation-a.${RUN}@example.test`)).status()).toBe(200);
      await page.getByTestId("client-relations").getByTestId("client-relation-kind").selectOption("sibling");
      await page.getByTestId("client-relations").getByTestId("client-relation-add").click();
      await expect(page.getByTestId("client-relation-error")).toBeVisible({ timeout: 15_000 });
      await shot(page, "04-duplicate");

      const profile = await bff(page, "GET", `travelers/${a}`);
      relationId = ((profile.body as { relations?: { relation_id: string; traveler_id: string }[] }).relations ?? []).find(
        (r) => r.traveler_id === b,
      )?.relation_id ?? null;
      expect(relationId).not.toBeNull();
      expect(termInUrl).toEqual([]);
    } finally {
      if (relationId) await bff(page, "DELETE", `travelers/${a}/relations/${relationId}`);
      await bff(page, "DELETE", `travelers/${a}`);
      await bff(page, "DELETE", `travelers/${b}`);
    }
  });
});
