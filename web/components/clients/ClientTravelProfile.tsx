"use client";
// web/components/clients/ClientTravelProfile.tsx — the F2 travel profile of the client record (AA-937, card CRM-09):
// bands and codes only. Split out of ClientProfileView (AA-1337). The form starts from the saved profile every time it
// opens (its state lives in the form, so a cancelled edit leaves nothing behind) and sends only the answers touched.
import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, K, Select, SPACE, TYPE } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { dl, FormActions, FragmentRow, useFormSave, yesNo, type ClientSend, type SendResult } from "@/components/clients/clientParts";
import { label, PROFILE_CHOICES, type ClientProfile, type ProfileChoice } from "@/lib/clients";
import { type Lang, type MessageKey, t } from "@/lib/i18n";

const CHOICE_PREFIX: Record<ProfileChoice, string> = {
  budget_band: "budget",
  pace: "style",
  group_pref: "group",
  fitness_band: "fitness",
  trek_experience: "trek",
  accommodation_tier: "tier",
  occasion: "occasion",
  budget_flex: "flex",
  decision_maker: "decider",
  booking_timeline: "timeline",
};
const PREFIX_OF_FLAG = { dietary_flags: "dietary", mobility_flags: "mobility" } as const;

type Profile = ClientProfile["profile"];

export function ClientTravelProfile({ travelerId, profile, editing, onEditing, send, busy, lang }: { travelerId: string; profile: Profile; editing: boolean; onEditing: (on: boolean) => void; send: ClientSend; busy: boolean; lang: Lang }) {
  return (
    <Panel title={t(lang, "clients.profile")} testId="client-profile">
      {editing ? (
        <ProfileForm profile={profile} lang={lang} busy={busy} onClose={() => onEditing(false)} onSave={(changes) => send("PATCH", `travelers/${travelerId}/profile`, changes)} />
      ) : (
        <>
          <ProfileList profile={profile} lang={lang} />
          <p style={{ margin: `${SPACE.sm} 0`, fontSize: TYPE.caption, color: K.muted }}>{t(lang, "clients.profileNote")}</p>
          <span data-client-edit="travel">
            <Button size="sm" variant="secondary" onClick={() => onEditing(true)}>
              {t(lang, "clients.edit")}
            </Button>
          </span>
        </>
      )}
    </Panel>
  );
}

function ProfileList({ profile, lang }: { profile: Profile; lang: Lang }) {
  if (!profile) return <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "clients.noProfile")}</p>;
  return (
    <dl style={dl}>
      {(Object.keys(PROFILE_CHOICES) as ProfileChoice[]).map((k) => (
        <FragmentRow key={k} term={t(lang, `profile.${k}` as MessageKey)} value={label(lang, CHOICE_PREFIX[k], profile[k] ?? null)} />
      ))}
      <FragmentRow term={t(lang, "profile.residence_country")} value={profile.residence_country ?? "—"} />
      <FragmentRow term={t(lang, "profile.altitude_ok")} value={yesNo(lang, profile.altitude_ok)} />
      <FragmentRow term={t(lang, "profile.competing_quotes")} value={yesNo(lang, profile.competing_quotes)} />
      <FragmentRow term={t(lang, "profile.interests")} value={profile.interests.join(", ") || "—"} />
      {(["dietary_flags", "mobility_flags"] as const).map((k) => (
        <FragmentRow key={k} term={t(lang, `profile.${k}` as MessageKey)} value={profile[k].map((c) => label(lang, PREFIX_OF_FLAG[k], c)).join(", ") || "—"} />
      ))}
      <FragmentRow term={t(lang, "profile.repeat_count")} value={String(profile.repeat_count)} />
    </dl>
  );
}

function ProfileForm({ profile, lang, busy, onClose, onSave }: { profile: Profile; lang: Lang; busy: boolean; onClose: () => void; onSave: (changes: Record<string, unknown>) => Promise<SendResult> }) {
  const { error, save } = useFormSave(onClose);
  const [bands, setBands] = useState<Record<string, string>>({});
  const set = (key: string, value: string) => setBands((s) => ({ ...s, [key]: value }));
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector<HTMLElement>("select, input")?.focus(), []);
  return (
    <form
      ref={form}
      onSubmit={async (e) => {
        e.preventDefault();
        const changes: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(bands)) {
          if (k === "interests") changes.interests = v.split(",").map((x) => x.trim().toLowerCase().replace(/\s+/g, "_")).filter(Boolean);
          else if (k === "altitude_ok" || k === "competing_quotes") changes[k] = v === "" ? null : v === "yes";
          else changes[k] = v === "" ? null : k === "residence_country" ? v.toUpperCase() : v;
        }
        if (!Object.keys(changes).length) onClose();
        else await save(() => onSave(changes));
      }}
      style={{ display: "grid", gap: SPACE.sm }}
    >
      {(Object.keys(PROFILE_CHOICES) as ProfileChoice[]).map((k) => (
        <Field key={k} label={t(lang, `profile.${k}` as MessageKey)}>
          <Select
            value={bands[k] ?? profile?.[k] ?? ""}
            onChange={(e) => set(k, e.target.value)}
            options={[{ value: "", label: "—" }, ...PROFILE_CHOICES[k].map((code) => ({ value: code, label: label(lang, CHOICE_PREFIX[k], code) }))]}
          />
        </Field>
      ))}
      {(["altitude_ok", "competing_quotes"] as const).map((k) => (
        <Field key={k} label={t(lang, `profile.${k}` as MessageKey)}>
          <Select
            value={bands[k] ?? yesNoValue(profile?.[k])}
            onChange={(e) => set(k, e.target.value)}
            options={[
              { value: "", label: t(lang, "common.unknown") },
              { value: "yes", label: t(lang, "common.yes") },
              { value: "no", label: t(lang, "common.no") },
            ]}
          />
        </Field>
      ))}
      <Field label={t(lang, "profile.residence_country")}>
        <Input value={bands.residence_country ?? profile?.residence_country ?? ""} maxLength={2} onChange={(e) => set("residence_country", e.target.value)} />
      </Field>
      <Field label={t(lang, "profile.interests")}>
        <Input value={bands.interests ?? profile?.interests.join(", ") ?? ""} onChange={(e) => set("interests", e.target.value)} />
      </Field>
      <FormActions lang={lang} busy={busy} error={error} onCancel={onClose} />
    </form>
  );
}

function yesNoValue(v: boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  return v ? "yes" : "no";
}
