"use client";
// web/components/clients/NewClientForm.tsx — "New client" on A-06 (AA-937): a button that opens the kit Drawer
// (AA-1337). A name is enough (a companion without an e-mail is a valid client, card CRM-09 E test); an e-mail or phone
// already on file answers 409 with that client's id (body traveler_id), and the form offers to open it (R6 dedupe)
// instead of creating a twin. The form starts empty every time it opens.
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Drawer, Field, Input, K, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { type Lang, t } from "@/lib/i18n";

const EMPTY = { name: "", email: "", phone: "" };
type Draft = typeof EMPTY;

export function NewClientForm({ lang }: { lang: Lang }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const { ifClean, unsavedDialog } = useUnsavedClose(Object.values(draft).some(Boolean), { saving: busy, open }); // AA-1238
  const close = () => ifClean(() => setOpen(false));
  const hydrated = useHydrated();
  const name = useRef<HTMLInputElement>(null);
  return (
    <>
      <span data-testid="new-client-open" style={{ display: "contents" }}>
        <Button variant="primary" disabled={!hydrated} onClick={() => { setDraft(EMPTY); setOpen(true); }}>
          + {t(lang, "clients.new")}
        </Button>
      </span>
      <Drawer open={open} onClose={close} title={t(lang, "clients.newTitle")} testId="new-client-drawer" initialFocusRef={name}>
        <Form lang={lang} nameRef={name} draft={draft} onDraft={setDraft} busy={busy} setBusy={setBusy} onClose={close} onSaved={() => setOpen(false)} />
      </Drawer>
      {unsavedDialog}
    </>
  );
}

interface FormProps {
  lang: Lang;
  nameRef: React.RefObject<HTMLInputElement | null>;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
}

function Form({ lang, nameRef, draft, onDraft, busy, setBusy, onClose, onSaved }: FormProps) {
  const router = useRouter();
  const { name, email, phone } = draft;
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => onDraft({ ...draft, [key]: e.target.value });
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    setExisting(null);
    const res = await bffSend<{ traveler_id: string }>("POST", "travelers", {
      display_name: name,
      email: email.trim() || null,
      phone: phone.trim() || null,
    });
    setBusy(false);
    if (res.ok) {
      onSaved();
      router.push(`/clients/${res.data.traveler_id}`);
      return;
    }
    if (res.redirecting) return;
    if (res.status === 409) {
      setError(t(lang, "clients.duplicate"));
      const id = (res.body as { traveler_id?: unknown } | undefined)?.traveler_id;
      if (typeof id === "string" && /^[0-9a-f-]{36}$/.test(id)) setExisting(id);
      return;
    }
    setError(t(lang, "clients.error.save"));
  }

  return (
    <form
      data-testid="new-client"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim() && !busy) void create();
      }}
      style={{ display: "grid", gap: SPACE.md, minWidth: 0 }}
    >
      <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{t(lang, "clients.newLead")}</p>
      <Field label={t(lang, "clients.newName")} required>
        <Input ref={nameRef} value={name} onChange={set("name")} maxLength={120} autoComplete="off" required />
      </Field>
      <Field label={t(lang, "clients.newEmail")}>
        <Input type="email" value={email} onChange={set("email")} maxLength={254} autoComplete="off" />
      </Field>
      <Field label={t(lang, "clients.newPhone")}>
        <Input type="tel" value={phone} onChange={set("phone")} maxLength={40} autoComplete="off" />
      </Field>
      {error && (
        <p role="alert" style={{ margin: 0, fontSize: TYPE.small, color: K.danger }}>
          {error} {existing && <a href={`/clients/${existing}`}>{t(lang, "clients.openExisting")}</a>}
        </p>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm }}>
        <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
          {t(lang, "clients.create")}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {t(lang, "clients.cancel")}
        </Button>
      </div>
    </form>
  );
}
