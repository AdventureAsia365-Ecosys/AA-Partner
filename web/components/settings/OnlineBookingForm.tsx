"use client";
// web/components/settings/OnlineBookingForm.tsx — Settings > How clients pay, "Online booking" (AA-1072, item crm-02): the
// owner's "Book now" switch (off by default, the business-owner default) and the form keys to put in the AA tour page
// link (<client host>/trip/<tour id>?f=<form key>): the key names the agency on the public page. AA-1092: the agency's
// price checks a minute (every visitor together; the ceiling that keeps a busy or abused page from flooding AA's quotes).
// AA-1335: one Save for both, sent as one PUT with what changed (the switch used to save at once, beside a Save that
// only took the number).
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Checkbox, Field, Input, K, SPACE, TYPE } from "@/app/_kit";
import { SettingsSection, type SectionMessage } from "@/components/settings/SettingsSection";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";

export interface OnlineBookingView {
  enabled: boolean;
  price_checks_per_minute: number;
  price_checks_bounds: { min: number; max: number; default: number };
  page_base: string | null;
  forms: { label: string; public_key: string }[];
}

type Bounds = OnlineBookingView["price_checks_bounds"];

export function inRange(n: number, bounds: Pick<Bounds, "min" | "max">): boolean {
  return n >= bounds.min && n <= bounds.max;
}

/** The bounds a refusal carries (``invalid_price_checks_per_minute``: ``min`` / ``max``), or null. */
export function serverBounds(body: unknown): { min: number; max: number } | null {
  const b = body as { min?: unknown; max?: unknown } | null;
  return b && typeof b.min === "number" && typeof b.max === "number" ? { min: b.min, max: b.max } : null;
}

type Kept = Pick<OnlineBookingView, "enabled" | "price_checks_per_minute">;

/** The body of a save: only what changed, so a number kept outside a narrowed range never blocks the switch; null when
 *  the typed number is not one the agency may set. ``kept`` is what this page saved last: ``view`` follows only once the
 *  refresh is back, and a value changed back before that still has to be sent. */
export function bookingChange(view: Kept, enabled: boolean, ceiling: string, bounds: Pick<Bounds, "min" | "max">, kept: Kept = view) {
  const n = Number(ceiling);
  const stored = kept.price_checks_per_minute;
  if (!ceiling.trim() || !Number.isInteger(n) || (!inRange(n, bounds) && n !== stored)) return null;
  return {
    ...(enabled === view.enabled && enabled === kept.enabled ? {} : { enabled }),
    ...(n === view.price_checks_per_minute && n === stored ? {} : { price_checks_per_minute: n }),
  };
}

export function OnlineBookingForm({ view, lang }: { view: OnlineBookingView; lang: Lang }) {
  const router = useRouter();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [enabled, setEnabled] = useState(view.enabled);
  const [ceiling, setCeiling] = useState(String(view.price_checks_per_minute));
  const [bounds, setBounds] = useState(view.price_checks_bounds);
  const { markSaved } = useUnsaved({ enabled, ceiling });
  const [kept, setKept] = useState<Kept>(view);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<SectionMessage>(null);
  const stored = view.price_checks_per_minute;
  // AA-1096 S280: AA may narrow the range after the owner saved; the saved value still applies and stays savable
  const storedOutside = !inRange(stored, bounds);
  const rangeError = (b: Pick<Bounds, "min" | "max">): SectionMessage => ({
    tone: "danger",
    text: fmt(tr("onlineBooking.ceilingRange"), { min: String(b.min), max: String(b.max) }),
  });

  async function save() {
    const change = bookingChange(view, enabled, ceiling, bounds, kept);
    if (!change) return setMessage(rangeError(bounds));
    if (Object.keys(change).length > 0) {
      setBusy(true);
      setMessage(null);
      const res = await bffSend("PUT", "settings/online-booking", change);
      setBusy(false);
      if (!res.ok) {
        if (res.detail !== "invalid_price_checks_per_minute") return setMessage({ tone: "danger", text: tr("error.api") });
        // the range may have changed since the page loaded: the API names the bounds it checked
        const range = serverBounds(res.body) ?? bounds;
        setBounds({ ...bounds, ...range });
        return setMessage(rangeError(range));
      }
      setKept({ enabled, price_checks_per_minute: Number(ceiling) });
      router.refresh();
    }
    markSaved();
    setMessage({ tone: "success", text: tr("onlineBooking.ceilingSaved") });
  }

  return (
    <SettingsSection
      title={tr("onlineBooking.title")}
      help={tr("onlineBooking.hint")}
      testId="online-booking"
      saveLabel={tr("onlineBooking.ceilingSave")}
      busy={busy}
      message={message}
      onSave={save}
      footer={
        view.forms.length === 0 ? (
          <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{tr("onlineBooking.noForm")}</p>
        ) : (
          view.forms.map((f) => (
            <p key={f.public_key} style={{ margin: 0, fontSize: TYPE.small, color: K.body, overflowWrap: "anywhere" }} data-testid="online-booking-link">
              <strong>{f.label}</strong>: {fmt(tr("onlineBooking.link"), { base: view.page_base ?? "/trip/", key: f.public_key })}
            </p>
          ))
        )
      }
    >
      <div style={{ display: "grid", gap: SPACE.xs }}>
        <Checkbox checked={enabled} disabled={busy} onChange={(e) => setEnabled(e.target.checked)} label={tr("onlineBooking.toggle")} data-testid="online-booking-toggle" />
        {/* what applies now, as saved: a tick not saved yet changes nothing for clients */}
        <p style={{ margin: 0, fontSize: TYPE.small, color: K.body }} data-testid="online-booking-state">
          {tr(view.enabled ? "onlineBooking.on" : "onlineBooking.off")}
        </p>
      </div>
      <Field
        label={tr("onlineBooking.ceiling")}
        hint={fmt(tr("onlineBooking.ceilingHint"), { min: String(bounds.min), max: String(bounds.max), default: String(bounds.default) })}
      >
        <Input
          size="sm"
          type="number"
          min={Math.min(bounds.min, stored)}
          max={Math.max(bounds.max, stored)}
          value={ceiling}
          onChange={(e) => setCeiling(e.target.value)}
          style={{ width: 110 }}
          data-testid="online-booking-ceiling"
        />
      </Field>
      {storedOutside && (
        <p style={{ margin: 0, fontSize: TYPE.small, color: K.amber }} data-testid="online-booking-outside-range">
          {fmt(tr("onlineBooking.outsideRange"), { value: String(stored), min: String(bounds.min), max: String(bounds.max) })}
        </p>
      )}
    </SettingsSection>
  );
}
