// e2e/helpers/trip.ts — AA-1329: the trip page in five tabs. A card that is not on the open tab is hidden, and the
// header shows one primary move (the other moves, Mark as lost, Cancel trip and Delete trip sit under More), so a spec
// opens the tab or the More menu before it reaches for a control there.
import { expect, type Page } from "@playwright/test";

export type TripTabKey = "overview" | "quote" | "bookings" | "money" | "travellers";

/** Open one of the trip page's tabs (its label carries data-testid="trip-tab-<key>"). */
export async function openTripTab(page: Page, tab: TripTabKey): Promise<void> {
  await page.getByTestId(`trip-tab-${tab}`).click();
  await expect(page.getByTestId(`trip-panel-${tab}`)).toBeVisible();
}

/**
 * An agent takes a trip nobody owns yet (an owner picks a name in the owner menu instead). The button goes once it is
 * theirs. No button = the inquiry form gives its trips to a member (Settings > Forms, default owner).
 */
export async function takeTrip(page: Page): Promise<void> {
  const take = page.getByTestId("crm-trip").getByRole("button", { name: /^take this trip$/i });
  await expect(take, "an unassigned trip offers Take this trip").toBeVisible({ timeout: 15_000 });
  await take.click();
  await expect(take).toHaveCount(0, { timeout: 15_000 });
}

/** Open the header's More menu (no-op when it is open). */
export async function openTripMore(page: Page): Promise<void> {
  const list = page.getByTestId("trip-more-list");
  if (await list.isVisible()) return;
  await page.getByTestId("trip-more").getByRole("button").click();
  await expect(list).toBeVisible();
}

/** Move the trip to `stage`: the header's primary button, else the same move under More. */
export async function tripMove(page: Page, stage: string): Promise<void> {
  const button = page.getByTestId(`trip-move-${stage}`).getByRole("button");
  if (!(await button.isVisible())) await openTripMore(page);
  await button.click();
}

/** Mark the trip lost with `reason` (More > Mark as lost, then the reason row under the header). */
export async function tripMarkLost(page: Page, reason: string): Promise<void> {
  await openTripMore(page);
  await page.getByTestId("trip-more-list").getByRole("button", { name: /^mark as lost$/i }).click();
  await page.getByTestId("trip-lost-reason").selectOption(reason);
  await page.getByTestId("trip-lost").getByRole("button", { name: /^mark lost$/i }).click();
}

/** Open the cancel dialog (More > Cancel trip, or "Check the cancellation" while AA has not confirmed). */
export async function tripOpenCancel(page: Page): Promise<void> {
  await openTripMore(page);
  await page.getByTestId("trip-cancel").getByRole("button").click();
}
