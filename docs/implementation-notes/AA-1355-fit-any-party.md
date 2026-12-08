# AA-1355 — Any party size in the CRM (S308, Jira PR-35 item 1)

The business owner's rule of 07/12/2026: AA runs a tour for any party, one traveller included; no condition on the
number of travellers. The full inventory (Booking, CRM, CIS, TripPlanner, root docs) is in AA-Booking
`docs/implementation-notes/AA-1355-fit-any-party.md`; the record is root ADR 0024 Note S308 and contract
`booking.b2b.v1` 1.21.

## Decisions

- The builder's AA add-on row no longer shows "From N travellers" (`addon.minPax`, EN and VI keys removed): a
  supplier's usual minimum is AA's to settle with its supplier, never the agency's condition. Booking 1.21 quotes a
  smaller party, so nothing else in the CRM refuses it.
- `AaAddon.min_pax` stays in the type and the API answer (contract field, unchanged); documented as not shown.

## Changed

- `web/components/proposals/BuilderAddonTab.tsx`, `web/lib/i18nPlannerPrices.ts`, `web/lib/aaAddons.ts` (doc),
  `CONTEXT.md` (AA add-on drawer).

## Tradeoffs

- Kept as they are, because they are the agency's own rules, not AA's: the retail price rule kind `group_size`
  (Settings > Pricing, the agency's markup or discount for N+ of its own customers) and the agency service catalogue
  tiers (a party below every tier already falls back to the service's own net). The AA departure "Minimum {n}
  travellers" text stays: fixed departures are hidden by Booking (dormant).

## Should know

- Display-only change; independent of the Booking PR (no contract field changes). Verified: vitest
  (`aaAddons`, i18n), `tsc --noEmit`, eslint on the touched files.
