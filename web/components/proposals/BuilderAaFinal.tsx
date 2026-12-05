"use client";
// web/components/proposals/BuilderAaFinal.tsx — AA-1359 (Jira PR-33 rule R3): every AA price is provisional until AA
// confirms. When AA's suppliers confirmed the client's AA items at a new net, AA prices the version's hold again and
// applies it at once, up or down (business owner decision D4b = C: nothing for the agency to accept). This row tells
// the agency: "AA updated the price of the client's AA items after the supplier confirmed: +50.00 USD (first quote
// 500.00 USD, now 550.00 USD). Review your client price." The amounts are read live (GET /proposals/{id}/aa-final-quote:
// B2B amounts, stripped for the assistant, who sees the sentence without them). The legal guard: when the rise after the
// hold is above Booking's policy value, it adds "The rise after the hold is above 8%: you may cancel the AA booking at
// no charge."
import { useEffect, useState } from "react";
import { K } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { fmt } from "@/lib/i18n";
import { formatAmount, type Proposal } from "@/lib/proposals";

export type FinalView = {
  status: Proposal["hold_final_status"];
  direction?: "lower" | "higher" | "unchanged" | null;
  b2b_total?: string | null;
  b2b_provisional_total?: string | null;
  b2b_change?: string | null;
  currency: string | null;
  free_cancel?: boolean;
  b2b_increase_pct?: string | null;
  free_cancel_above_pct?: string | null;
};

/** The free cancellation sentence of the live read, or null when the agency has no such right (pure). */
export function freeCancelText(view: FinalView | null, tr: (key: string) => string): string | null {
  if (view?.free_cancel !== true) return null;
  return fmt(tr("builder.aaFinal.freeCancel"), { limit: view.free_cancel_above_pct ? `${view.free_cancel_above_pct}%` : "" });
}

/** A version still open to the client whose AA hold AA priced again (pure). */
export function repriced(p: Proposal): boolean {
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
    change: `${sign}${formatAmount(view.b2b_change, currency, locale)}`,
    first: formatAmount(view.b2b_provisional_total, currency, locale),
    price: formatAmount(view.b2b_total, currency, locale),
  };
}

export function BuilderAaFinal({
  p,
  closed,
  tr,
  locale,
}: {
  p: Proposal;
  /** The trip is cancelled or being cancelled: nothing to tell. */
  closed: boolean;
  tr: (key: string) => string;
  locale: Parameters<typeof formatAmount>[2];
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
  const free = freeCancelText(view, tr);
  return (
    <span data-testid="builder-aa-final" data-state={view?.direction ?? "applied"} style={{ color: tone, fontSize: 12.5 }}>
      {money ? fmt(tr("builder.aaFinal.changed"), money) : tr("builder.aaFinal.updated")}
      {free && <span data-testid="builder-aa-free-cancel">{` ${free}`}</span>}
    </span>
  );
}
