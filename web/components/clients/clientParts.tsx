"use client";
// web/components/clients/clientParts.tsx — the small pieces the client record's cards share (AA-1337, split out of
// ClientProfileView): the term / value row, yes / no / unknown, and a form's Save and Cancel.
import { Button, K, SPACE, TYPE } from "@/app/_kit";
import { type Lang, t } from "@/lib/i18n";

/** One write of the record: true when it was saved (the page is re-read), false when an error is shown. */
export type ClientSend = (method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<boolean>;

export const dl: React.CSSProperties = { display: "grid", gridTemplateColumns: "max-content 1fr", gap: `${SPACE.xs} ${SPACE.md}`, margin: 0, fontSize: TYPE.small };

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
      <Button size="sm" variant="ghost" onClick={onCancel}>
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
