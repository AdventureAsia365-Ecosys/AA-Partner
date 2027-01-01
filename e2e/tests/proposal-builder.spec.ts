// e2e/tests/proposal-builder.spec.ts — AA-949, card CRM-21a (proposal model + day-list builder) on Dev, one synthetic
// trip. Prepared for e2e-dev.yml (it runs every spec of e2e/tests); NOT run by the lane that wrote it.
//   1. a prospect submits the inquiry form for Nepal, 6 nights, 2 adults; the agency's agent opens the trip (owners
//      and agents may do every step of this walk: api/app/permissions.py);
//   2. Proposal tab > "Start the builder" (USD) -> the builder page: day 0 "Before you go" + 7 days, every Nepal day
//      in Asia/Kathmandu shown as UTC+05:45 (card E), a Lodging block per night with "Client may swap" on (Fix E1), the
//      rooms line from the party (Fix B10);
//   3. AA-1144 (crm-080): an agency item sits on an "Other" block only and is a flight, visa, travel insurance or the
//      agency fee; a Lodging block's drawer offers no "Agency item". So day 1 gets an Other block "Flights" and "+ Add"
//      -> Agency item (Flight) twice (sell + net): the first becomes the default; the totals bar shows sell, net and
//      margin (owner and agent);
//   4. card R: a rule "Homestay excludes <the day 2 default>" through the BFF -> 422 option_conflict, nothing written;
//   5. §11.2: a write with a stale seq (another editor) -> 409 version_conflict {reason: edited}; the UI banner on a
//      stale page offers Reload;
//   6. (optional) the AA drawer: with E2ECRMAATOUR set and the AA-947 Booking partner row in place, an AA item is added
//      from a live quote with the agent's sell, above the net (net = Booking's b2b price, availability badge), then "Refresh AA
//      prices" from the page reports the prices it checked; else a note. AA-1332 (S300 UI audit T5/T6): first the
//      drawer's TourPicker finds the tour (an "Agency price" badge when AA prices it for agencies) and the live quote
//      preview shows agency net, AA's RRP, the suggested selling price and the margin before "Add AA item"; the drawer
//      never shows the generic "Something went wrong";
//   7. Settings: day 1 date + balance date; Publish v1 -> "Published"; a write to it -> 409 proposal_not_draft;
//   8. "New version from this" -> working copy v2 (lineage) -> Publish v2 -> v1 replaced;
//   9. the agency's owner, in a session of their own, reads the same net and margin on v2;
//  10. clean-up: the trip goes to the trash (proposals block nothing).
// The client-pick conflict of card E (the client swaps on v1 while the agent edits v2) needs the client page of
// CRM-21b (AA-950); it is covered by api/tests/integration/test_builder_api.py until then.
//
// Dev prerequisites: crm-019 applied, the AA-949 API + web deployed. Environment: E2ECRM,
// E2ECRMCLIENT, E2ECRMPARTNER, E2ECRMFORMKEY, E2ECRMAGENTEMAIL / PASSWORD / TOTP, E2ECRMEMAIL / PASSWORD / TOTP; optional
// E2ECRMAATOUR (the AA-973 seed tour, step 6).
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import { submitIntake } from "../helpers/intake";
import { crmUser, missingFor } from "../helpers/identity";
import { landOnPartner, signIn } from "../helpers/signin";
import { openTripTab } from "../helpers/trip";

const env = (name: string) => (process.env[name] ?? "").trim().replace(/\/+$/, "");
const CLIENT = env("E2ECRMCLIENT");
const PARTNER = env("E2ECRMPARTNER");
const FORM_KEY = env("E2ECRMFORMKEY");
const AGENT = crmUser("agent"); // who signs in where: helpers/identity.ts
const OWNER = crmUser("owner");
const AA_TOUR = env("E2ECRMAATOUR");
const SHOTS = "results";
const RUN = Date.now().toString(36);
const PROSPECT = { name: `E2E ${RUN} Builder`, email: `e2e.builder.${RUN}@example.invalid` };
const CARD_TOKEN = `E2E ${RUN} `;

interface Answer {
  status: number;
  body: any;
}

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/builder-${name}.png`, fullPage: true });
}

/** On a failure, one screenshot of the CRM page into results/ (the config takes none: the sign-in code page could be
 *  captured, so only a page on the CRM web's own origin is shot, never the managed login). */
async function shotOnFailure(page: Page, title: string) {
  try {
    if (page.isClosed() || !PARTNER || new URL(page.url()).origin !== new URL(PARTNER).origin) return;
    await shot(page, `failed-${title.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`);
  } catch {
    // best effort: never mask the failure itself
  }
}

async function hydrated(page: Page, testId: string) {
  await expect(page.getByTestId(testId)).toHaveAttribute("data-hydrated", "true", { timeout: 15_000 });
}

/** A same-origin call of the CRM web's BFF from the signed-in page (the browser's own cookies and Origin). */
async function bff(page: Page, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown): Promise<Answer> {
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

/** The builder's state as the server has it (never the toast). */
async function builder(page: Page, proposalId: string): Promise<any> {
  const res = await bff(page, "GET", `proposals/${proposalId}/builder`);
  expect(res.status, "GET proposals/{id}/builder").toBe(200);
  return res.body;
}

function inputDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** AA-1144: an "Other" block on the selected day (the only block type that takes the agency's own items). */
async function addOtherBlock(page: Page, title: string): Promise<Locator> {
  const form = page.getByTestId("builder-add-block");
  await form.locator('input[name="title"]').fill(title);
  await form.locator('select[name="type"]').selectOption("other", { timeout: 15_000 });
  const saved = page.waitForResponse((r) => /\/days\/[0-9a-f-]{36}\/blocks$/.test(r.url()) && r.request().method() === "POST", { timeout: 30_000 });
  await form.getByRole("button", { name: /^add block$/i }).click({ timeout: 15_000 });
  expect((await saved).status(), "POST days/{id}/blocks").toBe(201);
  const block = page.locator('[data-testid="builder-block"][data-type="other"]').filter({ hasText: title });
  await expect(block).toHaveCount(1, { timeout: 15_000 });
  return block;
}

async function addAgencyItem(page: Page, block: Locator, category: "flight" | "visa" | "insurance" | "fee", title: string, sell: string, net: string) {
  await block.getByRole("button", { name: /^\+ add$/i }).click({ timeout: 15_000 });
  const drawer = block.getByTestId("builder-drawer");
  // Every click and select has its own ceiling (run 45981939192 waited 8 min on a tab that is no longer offered).
  await drawer.getByRole("button", { name: /^agency item$/i }).click({ timeout: 15_000 });
  await drawer.getByTestId("builder-agency-category").selectOption(category, { timeout: 15_000 });
  await expect(async () => {
    await drawer.getByTestId("builder-agency-title").fill(title);
    await page.waitForTimeout(250);
    await expect(drawer.getByTestId("builder-agency-title")).toHaveValue(title);
  }).toPass({ timeout: 15_000 });
  await drawer.getByTestId("builder-agency-sell").fill(sell);
  await drawer.getByTestId("builder-agency-net").fill(net);
  const saved = page.waitForResponse((r) => r.url().includes("/options") && r.request().method() === "POST", { timeout: 30_000 });
  await drawer.getByRole("button", { name: /^add item$/i }).click({ timeout: 15_000 });
  expect((await saved).status()).toBe(201);
  await expect(block.getByTestId("builder-option").filter({ hasText: title })).toHaveCount(1, { timeout: 15_000 });
}

/** The one owner check of this walk: a few requests in a session of their own. */
async function ownerSeesNet(browser: Browser, proposalId: string, totals: { net_total: string | null; margin_total: string | null }) {
  expect(totals.net_total, "the agent reads the agency net").not.toBeNull();
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${PARTNER}/pipeline`);
    await signIn(page, OWNER);
    await landOnPartner(page, PARTNER);
    await page.goto(`${PARTNER}/pipeline`);
    const me = await bff(page, "GET", "me");
    expect(me.status).toBe(200);
    expect(me.body.member_role, "E2ECRMEMAIL must be the agency's owner").toBe("owner");
    const seen = (await builder(page, proposalId)).totals;
    expect({ net: seen.net_total, margin: seen.margin_total }).toEqual({ net: totals.net_total, margin: totals.margin_total });
  } finally {
    await context.close();
  }
}

test.describe("CRM-21a proposal builder on Dev", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: run through e2e-dev.yml");
  test.setTimeout(480_000);
  test.beforeAll(() => {
    for (const [k, v] of Object.entries({ CLIENT, PARTNER, FORM_KEY })) {
      if (!v) throw new Error(`missing ${k}`);
    }
    const missing = [...missingFor("agent"), ...missingFor("owner")];
    if (missing.length) throw new Error(`missing ${missing.join(", ")}`);
    if (!CLIENT.startsWith("https://") || !PARTNER.startsWith("https://")) throw new Error("origins must be https");
  });
  test.afterEach(async ({ page }, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus) await shotOnFailure(page, testInfo.title);
  });

  test("skeleton from Stage 1/2, Nepal +05:45, options, card R, version conflict, publish v1 and v2", async ({ page, context, browser }) => {
    // 1. Sign in; the inquiry -> the trip.
    await page.goto(`${PARTNER}/pipeline`);
    await signIn(page, AGENT);
    await landOnPartner(page, PARTNER);
    const client = await context.newPage();
    await client.goto(`${CLIENT}/c/f/${FORM_KEY}`);
    await hydrated(client, "intake-form");
    await client.getByTestId("intake-dest-nepal").click();
    await client.locator('select[name="budget_band"]').selectOption("2000_3500");
    await client.locator('select[name="trip_style"]').selectOption("balanced");
    await client.locator('input[name="nights"]').fill("6");
    await client.locator('input[name="name"]').fill(PROSPECT.name);
    await client.locator('input[name="email"]').fill(PROSPECT.email);
    await client.getByTestId("intake-consent").check();
    expect(await submitIntake(client)).toBe(202);
    await expect(client.getByTestId("intake-thanks")).toBeVisible({ timeout: 15_000 });
    await client.close();
    const card = page.getByTestId("trip-card").filter({ hasText: CARD_TOKEN });
    await expect
      .poll(
        async () => {
          await page.goto(`${PARTNER}/pipeline`);
          return card.count();
        },
        { timeout: 90_000, intervals: [5_000, 10_000] },
      )
      .toBeGreaterThan(0);
    await card.first().click();
    await hydrated(page, "crm-trip");
    const tripId = page.url().split("/").pop()?.split("?")[0] ?? "";
    expect(tripId).toMatch(/^[0-9a-f-]{36}$/);

    // 2. Start the builder from the Proposal card (AA-1329: on the Quote tab).
    await openTripTab(page, "quote");
    const section = page.getByTestId("proposal-builder");
    await expect(section).toBeVisible({ timeout: 15_000 });
    // AA-1191: the currency picker shows only when the platform enables more than USD (USD by default)
    const picker = section.getByTestId("builder-currency");
    if (await picker.count()) await picker.selectOption("USD");
    await section.getByRole("button", { name: /^start the builder$/i }).click();
    await page.waitForURL(/\/proposal\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await hydrated(page, "builder");
    const proposalId = page.url().split("/").pop() ?? "";
    let v = await builder(page, proposalId);
    expect(v.kind).toBe("builder");
    expect(v.status).toBe("draft");
    expect(v.days.map((d: any) => d.day_no)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(v.days.map((d: any) => d.tz))).toEqual(new Set(["Asia/Kathmandu"]));
    // Card E: a Nepal day shows +05:45 (API and page).
    expect(v.days[1].utc_offset).toBe("+05:45");
    await expect(page.getByTestId("builder-day-offset")).toContainText("UTC+05:45");
    expect(v.days[1].blocks[0].type).toBe("lodging");
    expect(v.days[1].blocks[0].client_may_swap).toBe(true);
    await expect(page.getByTestId("builder-rooms-line")).toContainText(/\dA/);
    await shot(page, "1-skeleton");

    // 3. AA-1144: the Lodging block takes AA items only (its drawer has no "Agency item"); two agency flights on day
    // 1's Other block, the first is the default.
    const day1Lodging = page.getByTestId("builder-block").first();
    await day1Lodging.getByRole("button", { name: /^\+ add$/i }).click({ timeout: 15_000 });
    await expect(day1Lodging.getByTestId("builder-drawer")).toBeVisible({ timeout: 15_000 });
    await expect(day1Lodging.getByTestId("builder-drawer").getByRole("button", { name: /^agency item$/i })).toHaveCount(0);
    await day1Lodging.getByTestId("builder-drawer").getByRole("button", { name: /^close$/i }).first().click({ timeout: 15_000 });
    const flightsBlock = await addOtherBlock(page, "Flights");
    await addAgencyItem(page, flightsBlock, "flight", "Kathmandu economy flight", "300", "180");
    await addAgencyItem(page, flightsBlock, "flight", "Kathmandu business flight", "420", "260");
    v = await builder(page, proposalId);
    const flights = v.days[1].blocks.find((b: any) => b.type === "other" && b.title === "Flights");
    expect(flights.options.map((o: any) => o.is_default)).toEqual([true, false]);
    expect(flights.options.map((o: any) => o.category)).toEqual(["flight", "flight"]);
    expect(flights.options[1].sell_delta).toBe("120.00");
    expect(v.totals.sell_total).toBe("300.00");
    expect(v.totals.net_total).toBe("180.00");
    await expect(page.getByTestId("builder-totals")).toContainText("40.0%");
    // Day 2 gets one item too (the rule below needs a second block with a default).
    await page.getByTestId("builder-day").filter({ hasText: /^Day 2/ }).click();
    const visaBlock = await addOtherBlock(page, "Visa");
    await addAgencyItem(page, visaBlock, "visa", "Nepal tourist visa", "250", "150");
    v = await builder(page, proposalId);
    await shot(page, "2-options");

    // 4. Card R: "economy flight excludes Nepal tourist visa" breaks the defaults -> 422, nothing written.
    const seqBefore = v.edit_seq;
    const day2Default = v.days[2].blocks.find((b: any) => b.type === "other" && b.title === "Visa").default_option_id;
    const refused = await bff(page, "POST", `proposals/${proposalId}/rules`, {
      seq: v.edit_seq,
      kind: "excludes",
      option_id: flights.options[0].option_id,
      target_option_id: day2Default,
    });
    expect(refused.status).toBe(422);
    expect(refused.body.detail).toBe("option_conflict");
    v = await builder(page, proposalId);
    expect(v.edit_seq).toBe(seqBefore);
    expect(v.rules).toEqual([]);

    // 5. §11.2: another editor's stale write -> 409 version_conflict; the page shows the banner and reloads.
    const ok = await bff(page, "PATCH", `proposals/${proposalId}/builder`, { seq: v.edit_seq, price_visibility: "total_only" });
    expect(ok.status).toBe(200);
    const stale = await bff(page, "PATCH", `proposals/${proposalId}/builder`, { seq: v.edit_seq, price_visibility: "total_with_deltas" });
    expect(stale.status).toBe(409);
    expect(stale.body.detail).toBe("version_conflict");
    expect(stale.body.reason).toBe("edited");
    // The open page still holds the old seq: its next write meets the same conflict and offers Reload.
    await page.getByTestId("builder-may-swap").first().click();
    await expect(page.getByTestId("builder-conflict")).toHaveAttribute("data-reason", "edited", { timeout: 15_000 });
    await shot(page, "3-conflict");
    await page.getByTestId("builder-conflict").getByRole("button", { name: /^reload$/i }).click();
    await expect(page.getByTestId("builder-conflict")).toHaveCount(0, { timeout: 15_000 });

    // 7 (before 6: AA quotes need the day 1 date). Settings: the day 1 date and the balance date.
    v = await builder(page, proposalId);
    const settings = await bff(page, "PATCH", `proposals/${proposalId}/builder`, {
      seq: v.edit_seq,
      // Inside the AA-973 seed contract window (today .. today + 90): a later day 1 is refused as aa_quote_refused.
      starts_on: inputDate(30),
      balance_due_on: inputDate(10),
    });
    expect(settings.status).toBe(200);

    // 6. (optional) An AA item from a live quote on day 1.
    if (AA_TOUR) {
      const product = await bff(page, "GET", `aa/products/${encodeURIComponent(AA_TOUR)}?currency=USD`);
      if (product.status === 200) {
        const component = (product.body.components as { component_id: string; kind: string }[]).find((c) => c.kind === "trip_plan") ?? product.body.components[0];
        v = await builder(page, proposalId);
        const lodgingId = v.days[1].blocks[0].option_block_id;
        // AA-1332 (T6): the quote preview answers the figures before the add, and stores nothing.
        const previewPath = `proposals/${proposalId}/blocks/${lodgingId}/aa-quote-preview?${new URLSearchParams({
          tour_source_id: AA_TOUR,
          component_id: component.component_id,
          component_kind: component.kind,
          ...(component.kind === "hotel_room" ? { nights: "2" } : {}),
        })}`;
        const preview = await bff(page, "GET", previewPath);
        expect([200, 409], `AA quote preview answered ${preview.status} ${preview.body?.detail ?? ""}`).toContain(preview.status);
        let sell = 1500;
        if (preview.status === 200) {
          expect(preview.body.currency).toBe("USD");
          expect(typeof preview.body.priced).toBe("boolean");
          expect("net_amount" in preview.body, "an agent sees the agency net").toBe(true);
          // Above the net: an agent cannot publish a sale below cost without the owner (409 discount_needs_approval).
          sell = Math.max(sell, Math.ceil(Number(preview.body.net_amount ?? 0) * 1.25));
          expect((await builder(page, proposalId)).edit_seq, "a preview writes nothing").toBe(v.edit_seq);
        }
        // AA-1332 (T5): the drawer's TourPicker finds the tour by its title; picking it shows the preview panel.
        const title = String(product.body.tour?.title ?? "");
        if (title) {
          const lodging = page.getByTestId("builder-block").first();
          await lodging.getByRole("button", { name: /^\+ add$/i }).click({ timeout: 15_000 });
          const drawer = lodging.getByTestId("builder-drawer");
          await drawer.getByTestId("builder-aa-search").fill(title.split(" ").slice(0, 2).join(" "));
          const option = drawer.getByTestId("builder-aa-tour-option").filter({ hasText: title }).first();
          await expect(option, "the picker lists the AA tour").toBeVisible({ timeout: 30_000 });
          await option.click({ timeout: 15_000 });
          if (component.kind === "trip_plan") {
            await expect(drawer.getByTestId("builder-aa-preview").or(drawer.getByTestId("builder-drawer-error"))).toBeVisible({ timeout: 60_000 });
          }
          await expect(drawer, "never the generic error line").not.toContainText(/something went wrong/i);
          await shot(page, "2a-aa-picker-preview");
          await drawer.getByRole("button", { name: /^close$/i }).first().click({ timeout: 15_000 });
        }
        const added = await bff(page, "POST", `proposals/${proposalId}/blocks/${lodgingId}/aa-options`, {
          seq: v.edit_seq,
          tour_source_id: AA_TOUR,
          component_id: component.component_id,
          component_kind: component.kind,
          // Priced now: an AA item without a sell blocks Publish (aa_item_unpriced, design §4.6).
          sell_amount: sell.toFixed(2),
          ...(component.kind === "hotel_room" ? { nights: 2 } : {}),
        });
        expect([201, 409], `AA option answered ${added.status} ${added.body?.detail ?? ""}`).toContain(added.status);
        if (added.status === 201) {
          const aa = added.body.days[1].blocks[0].options.find((o: any) => o.source === "aa");
          expect(aa.net_amount).not.toBeNull();
          expect(aa.aa.unpriced).toBe(false);
          expect(["instant", "on_request"]).toContain(aa.availability);
          // Refresh AA prices from the page: it says how many prices it checked.
          await page.reload();
          await hydrated(page, "builder");
          await expect(page.getByTestId("builder"), "the reload must land on the working copy").toHaveAttribute("data-status", "draft");
          // The kit Button forwards no data-* props: the test id is on a wrapper span, the button is inside it. Run
          // 40262333536 clicked a test id that never reached the DOM and waited 545 s; fail fast with a reason instead.
          const refresh = page.getByTestId("builder-aa-refresh").getByRole("button", { name: /^refresh aa prices$/i });
          await expect(refresh, "Refresh AA prices is shown on a draft with an AA option").toBeVisible({ timeout: 30_000 });
          await expect(refresh, "Refresh AA prices is enabled once hydrated and idle").toBeEnabled({ timeout: 15_000 });
          await refresh.click({ timeout: 15_000 });
          await expect(page.getByTestId("builder-message")).toContainText(/AA prices checked/, { timeout: 60_000 });
          await shot(page, "2b-aa-refresh");
        } else {
          test.info().annotations.push({ type: "note", description: `AA item not added: ${added.body.detail}` });
        }
      } else {
        test.info().annotations.push({ type: "note", description: `AA product look-up ${product.status}: AA step skipped` });
      }
    } else {
      test.info().annotations.push({ type: "note", description: "E2ECRMAATOUR not set: AA drawer step skipped" });
    }

    // 7. Publish v1 from the page.
    await page.reload();
    await hydrated(page, "builder");
    await page.getByTestId("builder-header").getByRole("button", { name: /^publish v1$/i }).click();
    await expect(page.getByTestId("builder")).toHaveAttribute("data-status", "published", { timeout: 15_000 });
    v = await builder(page, proposalId);
    expect(v.status).toBe("published");
    expect(v.price_hash).toMatch(/^[0-9a-f]{64}$/);
    const sealed = await bff(page, "PATCH", `proposals/${proposalId}/builder`, { seq: v.edit_seq, intro: "late change" });
    expect(sealed.status).toBe(409);
    expect(sealed.body.detail).toBe("proposal_not_draft");
    await shot(page, "4-published");

    // 8. New version from v1 -> v2 -> publish: v1 replaced.
    await page.getByTestId("builder-header").getByRole("button", { name: /^new version from this$/i }).click();
    await page.waitForURL((url) => !url.pathname.endsWith(proposalId), { timeout: 30_000 });
    await hydrated(page, "builder");
    const v2Id = page.url().split("/").pop() ?? "";
    const v2 = await builder(page, v2Id);
    expect(v2.version).toBe(2);
    expect(v2.based_on.version).toBe(1);
    expect(v2.totals.sell_total).toBe(v.totals.sell_total);
    await page.getByTestId("builder-header").getByRole("button", { name: /^publish v2$/i }).click();
    await expect(page.getByTestId("builder")).toHaveAttribute("data-status", "published", { timeout: 15_000 });
    expect((await builder(page, proposalId)).status).toBe("superseded");
    await shot(page, "5-v2");

    // 9. The agency's owner reads the same version with the same agency net and margin.
    await ownerSeesNet(browser, v2Id, v2.totals);

    // 10. Clean-up: the trip goes to the trash (an agent deletes their own trips and the ones nobody took).
    const deleted = await bff(page, "DELETE", `trips/${tripId}`);
    expect(deleted.status, `trip delete answered ${deleted.status} ${deleted.body?.detail ?? ""}`).toBe(200);
  });
});
