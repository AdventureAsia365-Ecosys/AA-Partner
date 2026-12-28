// e2e/helpers/rate.ts — AA-1470: the CRM API answers 429 above `crm.rate.member_per_minute` requests of one member in a
// minute (600 by default). A long spec opens trip pages faster than a person does (576 to 671 requests in its busiest
// minute, 24-25/12/2026), and the specs share the owner identity, so the next spec's first page was refused. Until each
// spec has its own identity (AA-1470 part 2), a spec that fills the minute lets it pass before the next one signs in.
export const RATE_WINDOW_MS = 60_000; // technical-constant: the limiter's window (api/app/ratelimit.py WINDOW_S)

export function letRateWindowPass(): Promise<void> {
  return new Promise((done) => setTimeout(done, RATE_WINDOW_MS));
}
