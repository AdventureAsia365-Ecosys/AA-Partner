"use client";
// web/components/clients/ClientIdentity.tsx — identity and contact of the client record (AA-937, card CRM-09; design v3
// §4.4). Split out of ClientProfileView (AA-1337). Every value is masked until the member reveals it with a reason. Edit
// starts from what the member may see: the display name, and any value revealed on this page; a hidden field stays
// empty, says it is unchanged unless typed, and is never sent empty or as mask characters (lib/clientRecord). A form
// that closes, by any path, masks everything again.
import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, K, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { FormActions, useFormSave, type ClientSend, type SendResult } from "@/components/clients/clientParts";
import { RevealField } from "@/components/clients/RevealField";
import { IDENTITY_FIELDS, identityChanges, type IdentityField, type KnownIdentity } from "@/lib/clientRecord";
import { REVEAL_FIELDS, type ClientProfile } from "@/lib/clients";
import { type Lang, type MessageKey, t } from "@/lib/i18n";

type Traveler = ClientProfile["traveler"];
const MASKED = REVEAL_FIELDS.filter((f): f is Exclude<typeof f, "health"> => f !== "health");
const inputType = (f: IdentityField) => (f === "dob" || f === "passport_expiry" ? "date" : f === "email" ? "email" : "text");

export function ClientIdentity({ traveler, editing, onEditing, send, busy, lang }: { traveler: Traveler; editing: boolean; onEditing: (on: boolean) => void; send: ClientSend; busy: boolean; lang: Lang }) {
  const [revealed, setRevealed] = useState<KnownIdentity>({});
  const [wasEditing, setWasEditing] = useState(editing);
  if (wasEditing !== editing) {
    // The form closed: the card shows every value masked again, so the next Edit must not know them either.
    setWasEditing(editing);
    if (!editing) setRevealed({});
  }
  const id = traveler.traveler_id;
  return (
    <Panel title={t(lang, "clients.identity")} testId="client-identity">
      {editing ? (
        <IdentityForm
          known={{ ...revealed, display_name: traveler.display_name }}
          filled={traveler.filled}
          lang={lang}
          busy={busy}
          onClose={() => onEditing(false)}
          onSave={(changes) => send("PATCH", `travelers/${id}`, changes)}
        />
      ) : (
        <>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: SPACE.sm }}>
            {MASKED.map((f) => (
              <li key={f}>
                <RevealField
                  travelerId={id}
                  field={f}
                  filled={traveler.filled[f]}
                  lang={lang}
                  label={t(lang, `field.${f}` as MessageKey)}
                  onValue={(v) => setRevealed((r) => ({ ...r, [f]: typeof v === "string" ? v : undefined }))}
                />
              </li>
            ))}
          </ul>
          <p style={{ margin: `${SPACE.sm} 0`, fontSize: TYPE.caption, color: K.muted }}>{t(lang, "clients.identityNote")}</p>
          <span data-client-edit="overview">
            <Button size="sm" variant="secondary" onClick={() => onEditing(true)}>
              {t(lang, "clients.edit")}
            </Button>
          </span>
        </>
      )}
    </Panel>
  );
}

function IdentityForm({ known, filled, lang, busy, onClose, onSave }: { known: KnownIdentity; filled: Traveler["filled"]; lang: Lang; busy: boolean; onClose: () => void; onSave: (changes: ReturnType<typeof identityChanges>) => Promise<SendResult> }) {
  const { error, save } = useFormSave(onClose);
  const [start] = useState(known); // what was shown when the form opened
  const [draft, setDraft] = useState<KnownIdentity>(known);
  const [nameless, setNameless] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const hidden = (f: IdentityField) => f !== "display_name" && filled[f] && start[f] === undefined;
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!draft.display_name?.trim()) {
          setNameless(true);
          first.current?.focus();
          return;
        }
        const changes = identityChanges(start, draft);
        if (!Object.keys(changes).length) onClose();
        else await save(() => onSave(changes));
      }}
      style={{ display: "grid", gap: SPACE.md }}
    >
      {IDENTITY_FIELDS.map((f) => (
        <Field
          key={f}
          label={t(lang, `field.${f}` as MessageKey)}
          required={f === "display_name"}
          hint={hidden(f) ? t(lang, "clientRecord.onFile") : undefined}
          error={f === "display_name" && nameless ? t(lang, "clientRecord.nameRequired") : undefined}
        >
          <Input
            ref={f === "display_name" ? first : undefined}
            value={draft[f] ?? ""}
            onChange={(e) => {
              if (f === "display_name") setNameless(false);
              setDraft((s) => ({ ...s, [f]: e.target.value }));
            }}
            type={inputType(f)}
            maxLength={f === "nationality" || f === "passport_country" ? 2 : 300}
            autoComplete="off"
          />
        </Field>
      ))}
      <FormActions lang={lang} busy={busy} error={error} onCancel={onClose} />
    </form>
  );
}
