// e2e/ux/nav.ts — AA-1299: the sidebar steps the UX measurement journeys of this repo share (CRM web and studio shells,
// kit NavGroup: a titled group folds; its toggle is "<group test id>-toggle").
import type { Locator, Page } from "@playwright/test";
import type { JourneyRun } from "./journey";

/** A first visit: the sidebar's saved fold state (kit sidebarStore, keys aa_nav_groups:<app>) is cleared. */
export async function clearNavFolds(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("aa_nav_groups:")) window.localStorage.removeItem(key);
    }
  });
}

/**
 * Open `link` of a sidebar group the way a person does: one more click to unfold the group first when it is folded
 * (the run's variant says which). `toggle` is the group's header button.
 */
export async function openFromNav(
  j: JourneyRun,
  group: string,
  toggle: Locator,
  link: Locator,
  step: string,
  ready: Locator,
  url: RegExp,
): Promise<void> {
  if (await link.isVisible()) {
    j.variant = `${group} group open`;
  } else {
    j.variant = `${group} group folded`;
    await j.click(`Unfold the ${group} group`, toggle, link);
  }
  await j.click(step, link, ready, { url });
}
