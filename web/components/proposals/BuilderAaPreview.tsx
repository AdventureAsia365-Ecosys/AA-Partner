"use client";
// web/components/proposals/BuilderAaPreview.tsx — AA-1332 (S300 UI audit T6, P3-P05): what the builder AA drawer shows
// before "Add AA item", from the live quote preview (GET .../aa-quote-preview, nothing stored): the agency net, AA's RRP
// (for the party, and per person), the suggested selling price (and what it comes from) and its margin, so the agent
// reads the net before typing a selling price. The assistant sees AA's RRP only (the API sends her no net, margin or
// suggestion). No agency price yet, sold out: a plain note with the next step, never the generic error line.
import { useEffect, useState } from "react";
import { Field, Input, K, RADIUS, SPACE, TEXT, HAIRLINE, formatMoney } from "@/app/_kit";
import { AaSimulatedPill } from "@/components/AaSimulatedPill";
import { aaWarningText, previewNote, previewRows, type AaQuotePreview, type PreviewRow } from "@/lib/builder";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { moneyLang } from "@/lib/money";

/** The live preview of ``path`` (null = the pick is not complete: nothing asked). The answer is kept with the path it
 *  answers, so a pick changed meanwhile never shows an older answer; ``onAnswer`` gets the refusal code, or null. */
export function useAaQuotePreview({ path, onAnswer }: { path: string | null; onAnswer: (detail: string | null) => void }) {
  const [answer, setAnswer] = useState<{ key: string; data: AaQuotePreview | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void bffSend<AaQuotePreview>("GET", path).then((res) => {
      if (!live) return;
      setAnswer({ key: path, data: res.ok ? res.data : null });
      onAnswer(res.ok ? null : res.detail);
    });
    return () => {
      live = false;
    };
    // onAnswer only words the refusal; the path is everything the quote depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  const fresh = answer !== null && answer.key === path;
  return { preview: fresh ? answer.data : null, previewing: path !== null && !fresh };
}

/** True when the preview says AA has no space (the add would answer 409 aa_sold_out). */
export function aaSoldOut(preview: AaQuotePreview | null): boolean {
  return preview?.availability === "sold_out";
}

/** The drawer's error line (role status), nothing when there is none. */
export function DrawerError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="status" style={{ margin: 0, ...TEXT.small, color: K.danger }} data-testid="builder-drawer-error">
      {error}
    </p>
  );
}

/** The AA item's selling price (owner / agent): empty = the suggested price, shown as the placeholder. */
export function AaSellField({
  currency,
  sell,
  onSell,
  suggested,
  tr,
}: {
  currency: string;
  sell: string;
  onSell: (v: string) => void;
  suggested: string | null;
  tr: (key: string) => string;
}) {
  return (
    <Field label={fmt(tr("builder.option.sellFor"), { currency })} hint={suggested ? tr("builder.preview.sellHint") : undefined}>
      <Input size="sm" inputMode="decimal" value={sell} placeholder={suggested ?? undefined} onChange={(e) => onSell(e.target.value)} data-testid="builder-aa-sell" />
    </Field>
  );
}

function rowValue(row: PreviewRow, p: AaQuotePreview, tr: (k: string) => string, locale: string): string {
  if (row.amount === null) return tr("builder.preview.notPriced");
  const money = formatMoney(row.amount, p.currency, moneyLang(locale));
  if (row.key === "margin" && row.pct) return fmt(tr("builder.preview.marginPct"), { amount: money, pct: row.pct });
  return money;
}

function rowSub(row: PreviewRow, p: AaQuotePreview, tr: (k: string) => string, locale: string): string | null {
  if (row.key === "rrp" && p.rrp_per_person && p.party > 1) {
    return fmt(tr("builder.preview.perPerson"), { price: formatMoney(p.rrp_per_person, p.currency, moneyLang(locale)) });
  }
  if (row.key === "suggested" && p.suggested_basis) return tr(`builder.preview.basis.${p.suggested_basis}`);
  return null;
}

export function BuilderAaPreview({
  preview,
  loading,
  canMoney,
  lang,
  locale,
}: {
  preview: AaQuotePreview | null;
  loading: boolean;
  canMoney: boolean;
  lang: Lang;
  locale: string;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  if (loading) {
    return (
      <p role="status" style={{ margin: 0, ...TEXT.small, color: K.muted }} data-testid="builder-aa-preview-loading">
        {tr("builder.preview.loading")}
      </p>
    );
  }
  if (!preview) return null;
  const note = previewNote(preview, canMoney);
  const warned = aaWarningText(preview.warnings, tr);
  return (
    <section
      aria-label={tr("builder.preview.title")}
      data-testid="builder-aa-preview"
      style={{ display: "grid", gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, border: `${HAIRLINE} solid ${K.line2}`, background: K.card }}
    >
      <span style={{ ...TEXT.small, fontWeight: 600, color: K.ink }}>{tr("builder.preview.title")}</span>
      <dl style={{ margin: 0, display: "grid", gap: SPACE.sm, gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
        {previewRows(preview, canMoney).map((row) => {
          const sub = rowSub(row, preview, tr, locale);
          return (
            <div key={row.key} style={{ display: "grid", gap: SPACE["2xs"], alignContent: "start" }} data-testid={`builder-aa-preview-${row.key}`}>
              <dt style={{ ...TEXT.caption, color: K.muted }}>{tr(`builder.preview.${row.key}`)}</dt>
              <dd style={{ margin: 0, ...TEXT.body, fontWeight: 600, color: K.ink, fontVariantNumeric: "tabular-nums" }}>
                {rowValue(row, preview, tr, locale)}
              </dd>
              {sub && <dd style={{ margin: 0, ...TEXT.caption, color: K.muted }}>{sub}</dd>}
            </div>
          );
        })}
      </dl>
      <AaSimulatedPill label={preview.simulated_label} />
      {warned && (
        <p role="status" style={{ margin: 0, ...TEXT.small, color: K.amber }} data-testid="builder-aa-preview-warning">
          {warned}
        </p>
      )}
      {note && (
        <p role="status" style={{ margin: 0, ...TEXT.small, color: preview.availability === "sold_out" ? K.danger : K.muted }} data-testid="builder-aa-preview-note">
          {tr(note)}
        </p>
      )}
    </section>
  );
}
