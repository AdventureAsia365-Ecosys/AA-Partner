"use client";
// web/components/clients/ClientHealth.tsx — the health codes of the client record (AA-937, card CRM-09; codes only, with
// the traveller's consent). Split out of ClientProfileView (AA-1337). Saving replaces the whole list, so codes already
// on file are revealed first (with a reason, one logged reveal) and the form opens with them ticked: a form that
// started empty used to wipe the hidden list. When the client withdrew the consent the API never reveals the codes: the
// card says so and Edit opens empty, so a new consent can be recorded with new codes.
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, K, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { FormActions, useFormSave, type ClientSend, type SendResult } from "@/components/clients/clientParts";
import { RevealField } from "@/components/clients/RevealField";
import { healthCodes, type HealthCodes } from "@/lib/clientRecord";
import { type ClientProfile, DIETARY, label, MEDICAL, MOBILITY } from "@/lib/clients";
import { type Lang, t } from "@/lib/i18n";

const HEALTH_GROUP = { dietary: "clients.healthDietary", mobility: "clients.healthMobility", medical: "clients.healthMedical" } as const;

export function ClientHealth({ travelerId, onFile, consent, send, busy, lang }: { travelerId: string; onFile: boolean; consent: ClientProfile["consent"][string] | undefined; send: ClientSend; busy: boolean; lang: Lang }) {
  const [known, setKnown] = useState<HealthCodes | null>(null);
  const [editing, setEditing] = useState(false);
  const { withdrawn, setWithdrawn } = useWithdrawn(consent);
  const locked = onFile && known === null && !withdrawn;
  const card = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    // A closed form, or a Reveal that went away, had the focus: give it to the card's first live control (after a
    // refused reveal only when the person has not moved on to another card).
    const active = document.activeElement;
    const free = !active || active === document.body || !!card.current?.contains(active);
    if (!editing && (wasEditing.current || (withdrawn && free))) card.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    wasEditing.current = editing;
  }, [editing, withdrawn]);
  function close() {
    setEditing(false);
    setKnown(null); // the codes are masked again, as after any edit
  }
  function refused(detail: string) {
    const gone = detail === "health_consent_withdrawn";
    if (gone) setWithdrawn(true);
    return gone;
  }
  async function store(body: HealthCodes & { consent_recorded: boolean }) {
    const res = await send("PUT", `travelers/${travelerId}/health`, body);
    if (res.ok) setWithdrawn(false); // the API stores codes only with a consent, so there is one now
    return res;
  }
  return (
    <Panel title={t(lang, "clients.health")} testId="client-health">
      <div ref={card}>
        {!onFile ? (
          <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "clients.noHealth")}</p>
        ) : withdrawn ? (
          <p id="client-health-withdrawn" role="alert" style={{ margin: 0, fontSize: TYPE.small, color: K.ink }}>
            {t(lang, "clientRecord.healthWithdrawn")}
          </p>
        ) : (
          !editing && (
            <RevealField travelerId={travelerId} field="health" filled lang={lang} label={t(lang, "clients.healthOnFile")} onValue={(v) => setKnown(v === null ? null : healthCodes(v))} onRefused={refused} />
          )
        )}
        <p style={{ margin: `${SPACE.sm} 0`, fontSize: TYPE.caption, color: K.muted }}>{t(lang, "clients.healthNote")}</p>
        {editing ? (
          <HealthForm start={known ?? healthCodes(null)} lang={lang} busy={busy} onClose={close} onSave={store} />
        ) : (
          <EditHealth locked={locked} describedBy={withdrawn ? "client-health-withdrawn" : undefined} onEdit={() => setEditing(true)} lang={lang} />
        )}
      </div>
    </Panel>
  );
}

/** Whether the API refused the reveal for a withdrawn consent. A newer consent statement (another member's) ends that. */
function useWithdrawn(consent: ClientProfile["consent"][string] | undefined) {
  const statement = `${consent?.at}|${consent?.value}`;
  const [refusedUnder, setRefusedUnder] = useState<string | null>(null);
  return { withdrawn: refusedUnder === statement, setWithdrawn: (on: boolean) => setRefusedUnder(on ? statement : null) };
}

/** Edit, closed until hidden codes were revealed; says why, on the page and to a screen reader. */
function EditHealth({ locked, describedBy, onEdit, lang }: { locked: boolean; describedBy: string | undefined; onEdit: () => void; lang: Lang }) {
  return (
    <>
      {locked && (
        <p id="client-health-locked" style={{ margin: `0 0 ${SPACE.sm}`, fontSize: TYPE.caption, color: K.muted }}>
          {t(lang, "clientRecord.healthHidden")}
        </p>
      )}
      <Button size="sm" variant="secondary" disabled={locked} aria-describedby={locked ? "client-health-locked" : describedBy} onClick={onEdit}>
        {t(lang, "clients.edit")}
      </Button>
    </>
  );
}

function HealthForm({ start, lang, busy, onClose, onSave }: { start: HealthCodes; lang: Lang; busy: boolean; onClose: () => void; onSave: (body: HealthCodes & { consent_recorded: boolean }) => Promise<SendResult> }) {
  const { error, save } = useFormSave(onClose);
  const [codes, setCodes] = useState(start);
  const [consentNow, setConsentNow] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector<HTMLElement>("input")?.focus(), []);
  return (
    <form
      ref={form}
      onSubmit={async (e) => {
        e.preventDefault();
        await save(() => onSave({ ...codes, consent_recorded: consentNow }));
      }}
      style={{ display: "grid", gap: SPACE.sm }}
    >
      {([["dietary", DIETARY], ["mobility", MOBILITY], ["medical", MEDICAL]] as const).map(([group, list]) => (
        <fieldset key={group} style={{ border: `1px solid ${K.line}`, borderRadius: 8, padding: SPACE.sm, margin: 0 }}>
          <legend style={{ fontSize: TYPE.caption, color: K.muted }}>{t(lang, HEALTH_GROUP[group])}</legend>
          <span style={{ display: "flex", flexWrap: "wrap", gap: `${SPACE.xs} ${SPACE.md}` }}>
            {list.map((code) => (
              <Checkbox
                key={code}
                label={label(lang, group, code)}
                checked={codes[group].includes(code)}
                onChange={(e) => setCodes((c) => ({ ...c, [group]: e.target.checked ? [...c[group], code] : c[group].filter((x) => x !== code) }))}
              />
            ))}
          </span>
        </fieldset>
      ))}
      <Checkbox label={t(lang, "clients.healthConsent")} checked={consentNow} onChange={(e) => setConsentNow(e.target.checked)} data-testid="health-consent" />
      <FormActions lang={lang} busy={busy} error={error} onCancel={onClose} save={t(lang, "clients.saveHealth")} />
    </form>
  );
}
