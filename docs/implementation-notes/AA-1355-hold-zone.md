# AA-1355 — AA hold times in the agency's time zone (CRM)

S307 live finding on the B2B pipeline epic: the builder page printed AA's hold end as "3:32 am UTC" (`BuilderPage`
passed no zone to `BuilderAaFinal`). Slice "hold time zone" of S308, with the Booking B2B desk change in AA-Booking.

## Decisions

- **Agency zone first, then the browser's, then UTC.** The agency zone is the pipeline setting
  (`crm.tenant_settings.timezone`). When the page has none (no settings row, an unknown zone name, or the trip page's
  invoices read failed for the role), the browser's zone is used, read only after hydration so the server render and
  the first client render agree (the S262 AA-957 hydration rule). UTC only when neither is known.
- **The builder view carries `agency_timezone`** (null when not set or not a known zone). The trip page keeps its
  existing source (the invoices read's `timezone`) and passes null, not "UTC", when that read fails.
- **The label stays**: `formatInstant` prints the short zone name ("GMT+7"), so a reader always knows the clock.

## Changed

- `api/app/proposals/builder.py`: the view's `agency_timezone`, from `agency_zone()` (pure, in
  `api/app/proposals/rules.py` with the other zone helpers: builder.py may not grow, code-health ratchet).
- `web/components/useDisplayZone.ts` (new): `displayZone` (pure) and `useDisplayZone` (hook).
- `web/components/proposals/BuilderPage.tsx`: the header notice uses the view's zone through `BuilderAaFinalInZone`
  (in `BuilderAaFinal.tsx`: resolves the zone with `useDisplayZone`; keeps BuilderPage.tsx within its line baseline).
- `web/components/proposals/ProposalPanel.tsx`, `web/components/ledger/LinesPanel.tsx`: resolve the zone once and pass it
  to the builder rows and AA supplier notes (they used a hard "UTC" fallback).
- `web/components/proposals/ClientBuilderProposal.tsx` (the agency's client's proposal page): the hold end in the
  reader's own zone, now with the zone label (it had none).
- `web/app/(crm)/pipeline/[tripId]/page.tsx`: `holdZone` (null when the invoices read fails) for those two panels;
  the other panels keep `agencyZone`.

## Tradeoffs

- The other panels of the trip page (workflows, money) keep their UTC fallback: they are not AA hold times and were not
  part of the finding. Changing them is a small follow-up if wanted.

## Should know

- No migration, no contract change. The B2B desk in Booking admin shows the same hold ends in the ops time zone (the
  AA-Booking change of this slice).
