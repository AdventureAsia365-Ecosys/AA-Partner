// web/tests/e2eCopyPins.test.ts — S309 guard: the English labels the Dev E2E specs assert on (e2e/helpers/copy.ts)
// are still the English text of their message keys. A copy change in lib/i18n.ts fails here, in the web pull request,
// and the change updates e2e/helpers/copy.ts with it; before this guard the nightly E2E Dev run on main found it
// (slice1 red for 17 h after the inquiry task's title changed). Run: npm test (CI: Web Build, "Unit tests").
import { describe, expect, it } from "vitest";
import { MESSAGES, type MessageKey } from "../lib/i18n";
import { EN_COPY, copyPattern, type CopyKey } from "../../e2e/helpers/copy";

describe("E2E copy pins", () => {
  const keys = Object.keys(EN_COPY) as CopyKey[];

  it("pins at least one label", () => {
    expect(keys.length).toBeGreaterThan(0);
  });

  it.each(keys)("%s is the English text the E2E spec expects", (key) => {
    expect(key in MESSAGES.en, `${key} is not a message key of lib/i18n.ts`).toBe(true);
    expect(MESSAGES.en[key as MessageKey]).toBe(EN_COPY[key]);
  });

  it("the spec pattern matches the label whatever the case", () => {
    for (const key of keys) expect(copyPattern(key).test(EN_COPY[key].toUpperCase())).toBe(true);
  });
});
