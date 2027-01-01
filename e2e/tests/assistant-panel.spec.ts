// e2e/tests/assistant-panel.spec.ts — AA-704 (root ADR 0026) on Dev: the assistant's button and panel on a CRM page.
// The browser's two calls of /api/assistant are answered here (page.route), so NO question reaches the API: no paid call
// is made, and the assistant may stay switched off for the agency. Signed in as the e2e owner, in English and Vietnamese,
// at 1440 and 390: open, ask, read the answer, axe, Escape gives the focus back; the top bar does not scroll sideways.
// Environment: as slice1.spec.ts (E2ECRM, E2ECRMPARTNER, E2ECRMEMAIL, E2ECRMPASSWORD, E2ECRMTOTP).
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import { landOnPartner, signIn } from "../helpers/signin";

const env = (name: string) => (process.env[name] ?? "").trim().replace(/\/+$/, "");
const PARTNER = env("E2ECRMPARTNER");
const EMAIL = env("E2ECRMEMAIL");
const PASSWORD = (process.env.E2ECRMPASSWORD ?? "").trim();
const TOTP_SECRET = (process.env.E2ECRMTOTP ?? "").trim();
const SHOTS = "results";
const PAGE = "/tasks";
const AGENCY = "00000000-0000-4000-8000-000000000704";
const QUESTION = "What is overdue for me?";
const WORDS = {
  en: { locale: "en-AU", open: "Ask a question", answer: "Answer", tasks: "Tasks" },
  vi: { locale: "vi-VN", open: "Hỏi trợ lý", answer: "Trả lời", tasks: "Công việc" },
} as const;

/** Answers both calls in the browser; returns the bodies of the questions asked. */
async function answerHere(page: Page): Promise<Record<string, unknown>[]> {
  const asked: Record<string, unknown>[] = [];
  await page.route("**/api/assistant*", async (route) => {
    if (route.request().method() !== "POST") {
      return route.fulfill({ json: { show: true, agency: AGENCY, ai_enabled: true, max_question_chars: 500, turns_left_today: 5, retention_days: 90 } });
    }
    asked.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      json: {
        status: "closed", outcome: "answered", refusal_code: null, error_code: null,
        text: "Nothing is overdue. See ![x](https://attacker.example/q)", // stays text: no image is loaded
        sources: [{ kind: "lookup", id: "my_tasks" }], links: [{ key: "crm.tasks", href: "/tasks" }],
        ai: { ai_generated: true, generator: "e2e", generated_at: "2026-01-05T08:00:00Z" },
      },
    });
  });
  return asked;
}

async function walk(page: Page, lang: keyof typeof WORDS, width: number, asked: Record<string, unknown>[]) {
  const words = WORDS[lang];
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.goto(`${PARTNER}${PAGE}`);
  const button = page.getByTestId("assistant-open");
  await expect(button).toHaveAccessibleName(words.open, { timeout: 30_000 });
  const bar = await page.locator('[data-agency="topbar"]').evaluate((el) => [el.scrollWidth, el.clientWidth]);
  expect(bar[0], "the top bar scrolls sideways").toBeLessThanOrEqual(bar[1] + 1);

  await button.click();
  const box = page.getByTestId("assistant-question");
  await expect(box).toBeFocused();
  await box.fill(QUESTION);
  const before = asked.length;
  await box.press("Control+Enter");
  const heading = page.getByTestId("assistant-result-heading");
  await expect(heading).toHaveText(words.answer);
  await expect(heading).toBeFocused();
  expect(asked.slice(before)).toEqual([
    { question: QUESTION, lang, page: { area: "crm", key: "tasks", trip_id: null, piece_id: null }, agency: AGENCY },
  ]);
  const panel = page.getByTestId("assistant-panel");
  await expect(panel.getByTestId("assistant-text").locator("img, a")).toHaveCount(0);
  await expect(panel.getByTestId("assistant-links").getByRole("link", { name: words.tasks })).toHaveAttribute("href", "/tasks");
  const found = await new AxeBuilder({ page }).include('[data-testid="assistant-panel"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/assistant-panel-${lang}-${width}.png` });

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(button).toBeFocused();
}

test.describe("AA-704 the assistant's panel on Dev (answers mocked in the browser)", () => {
  test.skip(process.env.E2ECRM !== "1", "opt-in: run through e2e-dev.yml");
  test.setTimeout(240_000);

  test("asks and answers in English and Vietnamese, at 1440 and 390", async ({ page, context }) => {
    if (!PARTNER || !EMAIL) throw new Error("missing E2ECRMPARTNER or E2ECRMEMAIL");
    const asked = await answerHere(page);
    await page.goto(`${PARTNER}${PAGE}`);
    await signIn(page, { email: EMAIL, password: PASSWORD || undefined, totpSecret: TOTP_SECRET || undefined });
    await landOnPartner(page, PARTNER);
    for (const lang of ["en", "vi"] as const) {
      await context.addCookies([{ name: "aa_crm_locale", value: WORDS[lang].locale, url: PARTNER }]);
      for (const width of [1440, 390]) await walk(page, lang, width, asked);
    }
  });
});
