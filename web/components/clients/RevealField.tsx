"use client";
// web/components/clients/RevealField.tsx — one masked F1 field with Reveal (AA-937, card CRM-09; design v3 §4.4,
// ui-mockups "Travellers: identity fields hidden, each view is logged"). Pressing Reveal asks why (a fixed reason
// code); Show calls POST /bff/travelers/{id}/reveal {field, reason}, which writes one audit event. The value stays in
// this component's state only (never in the URL, storage or a log) and is gone on the next page load.
// AA-1337: the keyboard focus never falls off the page: Reveal → the reason, Cancel or Hide → Reveal, a shown value →
// Hide (described by the value), a refused reveal → Show. A status line, always in the DOM, says "shown" / "hidden"
// (never the value, which Hide's description reads). Showing a hidden value again asks for a reason again.
// `onValue` hands the raw value to the client record's edit form (null when hidden).
// The buttons stay disabled until React hydrates (a click on the server HTML is lost, AA-936 E2E run 40060691620);
// stable test ids: show-{field} wraps Reveal, reveal-reason-{field} the reason, reveal-show-{field} wraps Show.
import { useEffect, useId, useRef, useState } from "react";
import { Button, K, useHydrated } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { MASK, REVEAL_REASONS, revealText, type RevealField as Field } from "@/lib/clients";
import { fmt, type Lang, type MessageKey, t } from "@/lib/i18n";

const select: React.CSSProperties = {
  font: "inherit",
  fontSize: 12.5,
  padding: "4px 6px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  maxWidth: "100%",
};

/** Read by a screen reader, not drawn. */
export const srOnly: React.CSSProperties = { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", border: 0 };

/** Focus the control under a test id after the next render, unless the person moved the focus elsewhere meanwhile. */
function useFocusNext() {
  const box = useRef<HTMLSpanElement>(null);
  const next = useRef<string | null>(null);
  useEffect(() => {
    if (!next.current || !box.current) return;
    const at = box.current.querySelector<HTMLElement>(`[data-testid="${next.current}"]`);
    const control = at?.matches("select") ? at : at?.querySelector<HTMLElement>("button:not(:disabled)");
    if (!control) return;
    next.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || box.current.contains(active)) control.focus();
  });
  return { box, focusNext: (testId: string) => void (next.current = testId) };
}

export function RevealField({
  travelerId,
  field,
  filled,
  lang,
  label,
  onValue,
  onRefused,
}: {
  travelerId: string;
  field: Field;
  filled: boolean;
  lang: Lang;
  label?: string;
  /** The raw value the member just revealed; null when they hide it again. */
  onValue?: (value: unknown) => void;
  /** The API's reason for a refused reveal. True: the caller explains it, so the general message is not shown. */
  onRefused?: (detail: string) => boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [value, setValue] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const hydrated = useHydrated();
  const { box, focusNext } = useFocusNext();
  const valueId = useId();
  const name = label ?? t(lang, `field.${field}` as MessageKey);

  async function show() {
    setBusy(true);
    setError(false);
    const res = await bffSend<{ value: unknown }>("POST", `travelers/${travelerId}/reveal`, { field, reason });
    if (!box.current) return; // the card opened its edit form meanwhile: nobody was shown the value, so nobody is handed it
    setBusy(false);
    if (!res.ok) {
      if (onRefused?.(res.detail)) return;
      setError(true);
      focusNext(`reveal-show-${field}`);
      return;
    }
    setValue(revealText(lang, field, res.data.value));
    setAsking(false);
    setReason("");
    setStatus(fmt(t(lang, "clientRecord.shownStatus"), { field: name }));
    focusNext(`reveal-hide-${field}`);
    onValue?.(res.data.value);
  }

  function ask() {
    setAsking(true);
    setStatus("");
    focusNext(`reveal-reason-${field}`);
  }

  function cancel() {
    setAsking(false);
    setReason("");
    setError(false);
    focusNext(`show-${field}`);
  }

  function hide() {
    setValue(null);
    setStatus(fmt(t(lang, "clientRecord.hiddenStatus"), { field: name }));
    focusNext(`show-${field}`);
    onValue?.(null);
  }

  return (
    <span ref={box} data-testid={`reveal-${field}`} style={{ position: "relative", display: "inline-flex", flexWrap: "wrap", gap: 6, alignItems: "center", minWidth: 0 }}>
      {label && <span style={{ fontSize: 12, color: K.muted }}>{label}</span>}
      {value !== null ? (
        <>
          <code id={valueId} data-testid={`revealed-${field}`} style={{ fontSize: 12.5, overflowWrap: "anywhere" }}>
            {value}
          </code>
          <span data-testid={`reveal-hide-${field}`} style={{ display: "contents" }}>
            <Button size="sm" variant="ghost" ariaLabel={fmt(t(lang, "clientRecord.hideField"), { field: name })} aria-describedby={valueId} onClick={hide}>
              {t(lang, "clientRecord.hide")}
            </Button>
          </span>
        </>
      ) : !filled ? (
        <span style={{ fontSize: 12.5, color: K.muted }}>—</span>
      ) : (
        <>
          <span aria-hidden style={{ fontSize: 12.5, color: K.muted, letterSpacing: 1 }}>
            {MASK}
          </span>
          {!asking ? (
            <span data-testid={`show-${field}`} style={{ display: "contents" }}>
              <Button size="sm" variant="ghost" disabled={!hydrated} ariaLabel={fmt(t(lang, "clientRecord.revealField"), { field: name })} onClick={ask}>
                {t(lang, "clients.reveal")}
              </Button>
            </span>
          ) : (
            <>
              <select aria-label={t(lang, "clients.why")} value={reason} onChange={(e) => setReason(e.target.value)} style={select} data-testid={`reveal-reason-${field}`}>
                <option value="">{t(lang, "clients.why")}</option>
                {REVEAL_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {t(lang, `why.${r}` as MessageKey)}
                  </option>
                ))}
              </select>
              <span data-testid={`reveal-show-${field}`} style={{ display: "contents" }}>
                <Button size="sm" variant="secondary" disabled={!reason || busy} onClick={() => void show()}>
                  {t(lang, "clients.show")}
                </Button>
              </span>
              <Button size="sm" variant="ghost" onClick={cancel}>
                {t(lang, "clients.cancel")}
              </Button>
            </>
          )}
        </>
      )}
      <span role="status" style={srOnly}>
        {status}
      </span>
      {error && (
        <span role="alert" style={{ fontSize: 12, color: K.danger }}>
          {t(lang, "trip.error")}
        </span>
      )}
    </span>
  );
}
