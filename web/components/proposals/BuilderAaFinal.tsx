"use client";
// web/components/proposals/BuilderAaFinal.tsx — AA-1359 (Jira PR-33 rule R3): every AA price is provisional until AA
// confirms. When AA's suppliers confirmed the client's AA items at a new net and AA's final price is higher than its
// first quote, the version's hold waits for the agency: the client cannot accept meanwhile. This row (owner / agent)
// shows the final and first AA totals, read live (GET /proposals/{id}/aa-final-quote: B2B amounts, stripped for the
// assistant), with "Accept AA's price" or "Decline" (AA releases the places at no charge; the client's next check holds
// them again and AA asks its suppliers anew). Test ids sit on wrappers (the kit Button forwards no data-* attribute).
import { useEffect, useState } from "react";
import { Button, K } from "@/app/_kit";
import { bffSend } from "@/lib/bffClient";
import { fmt } from "@/lib/i18n";
import { formatAmount, type Proposal } from "@/lib/proposals";

type FinalView = {
  status: Proposal["hold_final_status"];
  b2b_total?: string | null;
  b2b_provisional_total?: string | null;
  currency: string | null;
};

export function BuilderAaFinal({
  p,
  canDecide,
  busy,
  tr,
  locale,
  onDone,
  onError,
}: {
  p: Proposal;
  /** Owner or agent (the decision moves the agency's AA cost). */
  canDecide: boolean;
  busy: boolean;
  tr: (key: string) => string;
  locale: Parameters<typeof formatAmount>[2];
  onDone: (text: string) => void;
  onError: (code: string) => void;
}) {
  const [view, setView] = useState<FinalView | null>(null);
  const [working, setWorking] = useState(false);
  const [decided, setDecided] = useState<string | null>(null);
  const waiting = p.hold_final_status === "awaiting_acceptance" && decided === null;

  useEffect(() => {
    if (!waiting || !canDecide) return;
    let live = true;
    void bffSend<FinalView>("GET", `proposals/${p.proposal_id}/aa-final-quote`).then((res) => {
      if (live && res.ok) setView(res.data);
    });
    return () => {
      live = false;
    };
  }, [waiting, canDecide, p.proposal_id]);

  if (!waiting || !canDecide) return null;

  async function decide(decision: "accept" | "decline") {
    setWorking(true);
    const res = await bffSend<{ status: string }>("POST", `proposals/${p.proposal_id}/aa-final-quote`, { decision });
    setWorking(false);
    if (!res.ok) {
      onError(res.detail);
      return;
    }
    setDecided(res.data.status);
    onDone(tr(res.data.status === "accepted" ? "builder.aaFinal.accepted" : "builder.aaFinal.declined"));
  }

  const currency = view?.currency ?? p.currency;
  const price = view?.b2b_total ? formatAmount(view.b2b_total, currency, locale) : "";
  const first = view?.b2b_provisional_total ? formatAmount(view.b2b_provisional_total, currency, locale) : "";
  const off = busy || working;
  return (
    <div data-testid="builder-aa-final" style={{ display: "grid", gap: 6, color: K.amber, fontSize: 12.5 }}>
      <span>{fmt(tr("builder.aaFinal.awaiting"), { price, first })}</span>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <span data-testid="builder-aa-final-accept">
          <Button size="sm" variant="primary" disabled={off} onClick={() => void decide("accept")}>
            {tr("builder.aaFinal.accept")}
          </Button>
        </span>
        <span data-testid="builder-aa-final-decline">
          <Button size="sm" variant="secondary" disabled={off} onClick={() => void decide("decline")}>
            {tr("builder.aaFinal.decline")}
          </Button>
        </span>
      </div>
    </div>
  );
}
