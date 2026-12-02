// web/lib/loadState.ts — AA-1221 (S300 UI audit P0-11): when a section's read counts as failed. A refused or absent
// object (403, 404) is an answer: a section that is not for this person or this record stays hidden as before. Every
// other failure (the API unreachable, a timeout, 5xx, 429, 409 no agency selected) is an outage the reader must see:
// the section renders the kit LoadError with Retry, never nothing, an empty list or "all clear".

/** The answer was "not for you" or "not there" (the section is left out, not an error). */
export const ANSWER_STATUSES: readonly number[] = [403, 404];

/** True when the read failed in a way the section must show as an error. Null (never read) is not a failure. */
export function readFailed(result: { ok: boolean; status: number } | null | undefined): boolean {
  return !!result && !result.ok && !ANSWER_STATUSES.includes(result.status);
}
