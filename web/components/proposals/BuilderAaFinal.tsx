"use client";
// web/components/proposals/BuilderAaFinal.tsx — AA-1359 (Jira PR-33 rule R3): every AA price is provisional until AA
// confirms. When AA's suppliers confirmed the client's AA items at a new net, AA prices the version's hold again and
// applies it at once, up or down (business owner decision D4b = C: nothing for the agency to accept). This row tells
// the agency: "AA updated the price of the client's AA items after the supplier confirmed: +50.00 USD (first quote
// 500.00 USD, now 550.00 USD). Review your client price." The amounts are read live (GET /proposals/{id}/aa-final-quote:
// B2B amounts, stripped for the assistant, who sees the sentence without them). The agency decides what to do (S305: no
// free-cancel right; a cancellation follows AA's normal terms). AA-1362 (S306 rehearsal): the builder page's header shows
// the same notice (BuilderPage), so the agent reviewing the client price in the builder sees it too.
// AA-1355 (contract 1.20, root ADR 0024 7c / 12): then "AA holds this price until <time>" (the version's hold runs
// until then at the new price; releasing it before is free), in the agency timezone.
import { useEffect, useState } from "react";
import { K, SPACE, TYPE, formatMoney } from "@/app/_kit";
import { aaHeldUntil } from "@/lib/aa";
import type { BuilderView } from "@/lib/builder";
import { bffSend } from "@/lib/bffClient";
import { formatInstant, type DateLocale } from "@/lib/dates";
import { fmt } from "@/lib/i18n";
import { type Proposal } from "@/lib/proposals";
import { useDisplayZone } from "@/components/useDisplayZone";
import { moneyLang } from "@/lib/money";

export type FinalView = {
  status: Proposal["hold_final_status"];
  direction?: "lower" | "higher" | "unchanged" | null;
  b2b_total?: string | null;
  b2b_provisional_total?: string | null;
  b2b_change?: string | null;
  currency: string | null;
  /** AA-1355 (1.20): until when AA keeps the version's hold at this price; null when unknown. */
  hold_kept_until?: string | null;
  /** The hold's own end (an extension can run it past the kept time). */
  hold_expires_at?: string | null;
};

/** What the notice reads of a version: the trip's Proposal tab row passes its Proposal, the builder header its view. */
export type RepricedVersion = Pick<Proposal, "proposal_id" | "status" | "hold_final_status" | "currency">;

/** A version still open to the client whose AA hold AA priced again (pure). */
export function repriced(p: Pick<RepricedVersion, "status" | "hold_final_status">): boolean {
  return (p.status === "published" || p.status === "sent") && p.hold_final_status === "applied";
}

/** The change, the first and the final AA totals of the live read, formatted (null while not read or for a role
 * that does not see AA's prices; pure). */
export function amounts(
  view: FinalView | null,
  fallback: string,
  locale: string,
): { change: string; first: string; price: string } | null {
  if (!view?.b2b_total || !view.b2b_provisional_total || !view.b2b_change) return null;
  const currency = view.currency ?? fallback;
  const sign = view.b2b_change.startsWith("-") || Number(view.b2b_change) === 0 ? "" : "+";
  return {
    change: `${sign}${formatMoney(view.b2b_change, currency, moneyLang(locale))}`,
    first: formatMoney(view.b2b_provisional_total, currency, moneyLang(locale)),
    price: formatMoney(view.b2b_total, currency, moneyLang(locale)),
  };
}

/** AA-1355 (pure): " AA holds this price until <time>." after the notice (the later of the kept time and the hold's
 * end, so an extension never shows an earlier time), or "" when the time is unknown. */
export function keptText(view: FinalView | null, tr: (key: string) => string, locale: DateLocale, timeZone: string): string {
  const until = aaHeldUntil(view?.hold_kept_until, view?.hold_expires_at);
  if (!until) return "";
  return ` ${fmt(tr("builder.aaFinal.keptUntil"), { at: formatInstant(until, locale, timeZone) })}`;
}

export function BuilderAaFinal({
  p,
  closed,
  tr,
  locale,
  timeZone = "UTC",
}: {
  p: RepricedVersion;
  /** The trip is cancelled or being cancelled: nothing to tell. */
  closed: boolean;
  tr: (key: string) => string;
  locale: DateLocale;
  /** The agency timezone; UTC (labelled) when the page has none. */
  timeZone?: string;
}) {
  const [view, setView] = useState<FinalView | null>(null);
  const shown = repriced(p) && !closed;

  useEffect(() => {
    if (!shown) return;
    let live = true;
    void bffSend<FinalView>("GET", `proposals/${p.proposal_id}/aa-final-quote`).then((res) => {
      if (live && res.ok) setView(res.data);
    });
    return () => {
      live = false;
    };
  }, [shown, p.proposal_id]);

  if (!shown) return null;
  const money = amounts(view, p.currency, locale);
  const tone = view?.direction === "higher" ? K.amber : K.muted;
  return (
    <span data-testid="builder-aa-final" data-state={view?.direction ?? "applied"} style={{ color: tone, fontSize: 12.5, flexBasis: "100%" }}>
      {money ? fmt(tr("builder.aaFinal.changed"), money) : tr("builder.aaFinal.updated")}
      {keptText(view, tr, locale, timeZone)}
    </span>
  );
}

/** AA-1355 (S307 finding: "3:32 am UTC"): the builder header's notice, AA's hold end in the agency's zone, else the
 * browser's, labelled (useDisplayZone). */
export function BuilderAaFinalInZone({
  agencyZone,
  ...props
}: Omit<Parameters<typeof BuilderAaFinal>[0], "timeZone"> & { agencyZone: string | null | undefined }) {
  const timeZone = useDisplayZone(agencyZone);
  return <BuilderAaFinal {...props} timeZone={timeZone} />;
}

/** AA-1355: an accepted version whose AA price changed after it was sent. The header's net and margin follow AA's price
 * now; the client's price stays as accepted. */
export function BuilderAaNetChanged({ view, canMoney, tr, locale }: {
  view: BuilderView;
  canMoney: boolean;
  tr: (key: string) => string;
  locale: DateLocale;
}) {
  const { aa_net_sent: sent, aa_net_now: now } = view.totals;
  if (!canMoney || !sent || !now) return null;
  const money = (v: string) => formatMoney(v, view.currency, moneyLang(locale));
  return (
    <p style={{ margin: 0, paddingTop: SPACE.sm, fontSize: TYPE.small, color: K.muted }} data-testid="builder-aa-net-changed">
      {fmt(tr("builder.totals.aaNetChanged"), { from: money(sent), to: money(now) })}
    </p>
  );
}
