"use client";
// web/components/clients/ClientTrips.tsx — the trips of the client record, with the age band at departure (R32), and
// what the client agreed to. Split out of ClientProfileView (AA-1337).
import { K, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { dl } from "@/components/clients/clientParts";
import { NewTripDrawer } from "@/components/pipeline/NewTripDrawer";
import { bandLabel, consentLabel, roleText, type ClientProfile } from "@/lib/clients";
import type { DateLocale } from "@/lib/dates";
import { fmt, type Lang, t } from "@/lib/i18n";
import { stageLabel, whenLabel } from "@/lib/pipeline";

/** `newTrip`: the button sits here when the header's primary is another action (an archived client: Bring back). */
export function ClientTrips({ view, newTrip, lang, locale }: { view: ClientProfile; newTrip: boolean; lang: Lang; locale: DateLocale }) {
  return (
    <Panel title={t(lang, "clients.tripsTitle")} testId="client-trips">
      {newTrip && (
        <div style={{ marginBottom: SPACE.sm }}>
          <NewTripDrawer lang={lang} size="sm" variant="secondary" client={{ travelerId: view.traveler.traveler_id, name: view.traveler.display_name }} />
        </div>
      )}
      {view.trips.length === 0 ? (
        <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "clients.noTrips")}</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: SPACE.sm }}>
          {view.trips.map((trip) => (
            <li key={trip.trip_id} style={{ display: "grid", gap: SPACE.xs, fontSize: TYPE.small }}>
              <a href={`/pipeline/${trip.trip_id}`} style={{ color: K.ink, overflowWrap: "anywhere" }}>
                {trip.title}
              </a>
              <span style={{ fontSize: TYPE.caption, color: K.muted }}>
                {[whenLabel(trip, locale), stageLabel(lang, trip.stage), roleText(lang, trip.role), trip.age_band_at_departure ? fmt(t(lang, "clients.ageAtDeparture"), { band: bandLabel(lang, trip.age_band_at_departure) }) : null]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function ClientConsent({ consent, lang }: { consent: ClientProfile["consent"]; lang: Lang }) {
  return (
    <Panel title={t(lang, "clients.consent")} testId="client-consent">
      <dl style={dl}>
        <dt style={{ color: K.muted }}>{t(lang, "clients.consentContact")}</dt>
        <dd style={{ margin: 0 }}>{consentLabel(lang, consent, "contact")}</dd>
        <dt style={{ color: K.muted }}>{t(lang, "clients.consentMarketing")}</dt>
        <dd style={{ margin: 0 }}>{consentLabel(lang, consent, "marketing")}</dd>
        <dt style={{ color: K.muted }}>{t(lang, "clients.consentHealth")}</dt>
        <dd style={{ margin: 0 }}>{consentLabel(lang, consent, "health_data")}</dd>
      </dl>
    </Panel>
  );
}
