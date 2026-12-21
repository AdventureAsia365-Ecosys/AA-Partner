// e2e/ux/nav.ts — AA-1299: the sidebar steps the UX measurement journeys of this repo share (CRM web and studio shells,
// kit NavGroup: a titled group folds; its toggle is "<group test id>-toggle").
import type { Locator, Page } from "@playwright/test";
import type { JourneyRun } from "./journey";

/**
 * A first visit: the sidebar's saved fold state (kit sidebarStore, keys aa_nav_groups:<app>) and its saved icon-rail
 * state (key cis_sidebar: in the rail the groups have no header to click) are cleared.
 */
export async function clearNavFolds(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("aa_nav_groups:") || key === "cis_sidebar") window.localStorage.removeItem(key);
    }
  });
}

/** How long the unfold click may take before the walk looks at what the click did (a local state change: ~50 ms). */
const UNFOLD_TIMEOUT_MS = 5_000;
/** Reads of the header's aria-expanded, 250 ms apart, until two agree (5 s at most). */
const SETTLE_READS = 20;

async function expanded(toggle: Locator): Promise<string | null> {
  return toggle.getAttribute("aria-expanded", { timeout: UNFOLD_TIMEOUT_MS }).catch(() => null);
}

/**
 * The group's fold state as the kit renders it on its header (aria-expanded), once two reads 250 ms apart agree.
 * AA-1470: right after hydration the kit re-renders the stored fold state once (useSyncExternalStore reads the server
 * snapshot first), so the link's visibility at one instant can say "folded" for a group that opens in the next frame.
 */
async function settledExpanded(toggle: Locator): Promise<string | null> {
  let last = await expanded(toggle);
  for (let i = 0; i < SETTLE_READS; i += 1) {
    await toggle.page().waitForTimeout(250);
    const now = await expanded(toggle);
    if (now === last) return now;
    last = now;
  }
  return last;
}

/**
 * Open `link` of a sidebar group the way a person does: one more click to unfold the group first when it is folded
 * (the run's variant says which). `toggle` is the group's header button.
 *
 * AA-1470: walk 2 of the CRM journey timed out on "Unfold the CRM group" in the E2E Dev runs of 10/12, 19/12 and 21/12
 * while walk 1 passed every time. The state is now read from the header once it settles, and an unfold click that did
 * not take (the header still says folded) is clicked once more, as a person would; that second click is its own step
 * ("... again") and `observed.unfold_again` = 1, so the run still counts it instead of hiding it.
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
  const state = await settledExpanded(toggle);
  if (state === "true" || (state === null && (await link.isVisible()))) {
    j.variant = `${group} group open`;
  } else {
    j.variant = `${group} group folded`;
    try {
      await j.click(`Unfold the ${group} group`, toggle, link, { timeoutMs: UNFOLD_TIMEOUT_MS });
    } catch (error) {
      if ((await expanded(toggle)) !== "false") throw error;
      j.observed.unfold_again = 1;
      await j.click(`Unfold the ${group} group again`, toggle, link);
    }
  }
  await j.click(step, link, ready, { url });
}
