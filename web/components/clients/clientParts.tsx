"use client";
// web/components/clients/clientParts.tsx — the small pieces the client record's cards share (AA-1337, split out of
// ClientProfileView): the term / value row, yes / no / unknown, and a form's save, refusal, Save and Cancel.
import { useState } from "react";
import { Button, K, SPACE, TYPE } from "@/app/_kit";
import { type Lang, t } from "@/lib/i18n";

/** What a write came to: saved (the page is re-read), or refused with the words to show (null: signing in again). */
export type SendResult = { ok: boolean; error: string | null };
/** One write of the record. The caller shows the refusal, so one form's refusal never appears in another. */
export type ClientSend = (method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<SendResult>;

/** A form's save: closes the form when stored, else keeps why it was refused. The refusal lives and ends with the form. */
export function useFormSave(onClose: () => void) {
  const [error, setError] = useState<string | null>(null);
  async function save(write: () => Promise<SendResult>) {
    setError(null);
    const res = await write();
    if (res.ok) onClose();
    else setError(res.error);
  }
  return { error, save };
}

export const dl: React.CSSProperties = { display: "grid", gridTemplateColumns: "max-content 1fr", gap: `${SPACE.xs} ${SPACE.md}`, margin: 0, fontSize: TYPE.small };

/** Cancel waits for a running save: closing the form would drop the answer to it. */
export function FormActions({ lang, busy, error, onCancel, save }: { lang: Lang; busy: boolean; /** Why the last save was refused, next to the button that was pressed. */ error: string | null; onCancel: () => void; save?: string }) {
  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm }}>
      {error && (
        <span role="alert" style={{ flexBasis: "100%", fontSize: TYPE.small, color: K.danger }}>
          {error}
        </span>
      )}
      <Button size="sm" type="submit" variant="primary" disabled={busy}>
        {save ?? t(lang, "clients.save")}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
        {t(lang, "clients.cancel")}
      </Button>
    </span>
  );
}

export function FragmentRow({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt style={{ color: K.muted }}>{term}</dt>
      <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{value}</dd>
    </>
  );
}

export function yesNo(lang: Lang, v: boolean | null): string {
  if (v === null || v === undefined) return t(lang, "common.unknown");
  return t(lang, v ? "common.yes" : "common.no");
}
