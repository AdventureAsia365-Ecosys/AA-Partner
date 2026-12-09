// e2e/helpers/copy.ts — the English UI words the Dev E2E specs assert on, keyed by their web/lib/i18n.ts message key.
//
// The specs find elements by test id; a few also check the English label a person reads (owner rule S249: both hosts
// open in English). Those labels live here, never as a literal in a spec, and web/tests/e2eCopyPins.test.ts checks on
// every web pull request that each value is still the English text of its key. So a copy change in the web fails that
// unit test in the same pull request, instead of the nightly E2E Dev run on main (S309: the inquiry task's title
// changed from "Reply within 2 h" to "Reply to the new inquiry" and slice1 stayed red for 17 h).
export const EN_COPY = {
  "task.reply_inquiry": "Reply to the new inquiry",
} as const;

export type CopyKey = keyof typeof EN_COPY;

/** Case-insensitive pattern of a pinned label, for toContainText (regex metacharacters escaped). */
export function copyPattern(key: CopyKey): RegExp {
  return new RegExp(EN_COPY[key].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}
