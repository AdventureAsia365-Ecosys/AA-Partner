"use client";
// web/components/invoices/RefundsPanel.tsx — A-10 Payments, the refund requests to act on (card CRM-23 slice 3;
// design v3 §4.6): proposed ones to approve or reject, approved ones to mark refunded, each linked to its trip and
// invoice. AA-1334: it is the "Needs a decision" strip above the receivables, names the client, and shrinks to one
// quiet line when nothing waits. Every role sees the list; owner and agent act (an agent above the agency threshold is told to ask the owner).
import Link from "next/link";
import { useState } from "react";
import { Badge, K, Section, SPACE, TYPE } from "@/app/_kit";
import { RefundActions } from "@/components/invoices/RefundActions";
import type { DateLocale } from "@/lib/dates";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import type { RefundRequest } from "@/lib/invoices";
import { tripHref } from "@/lib/tripTabs";

export function RefundsPanel({
  refunds,
  role,
  lang,
  locale,
}: {
  refunds: RefundRequest[];
  role: string;
  lang: Lang;
  locale: DateLocale;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const [message, setMessage] = useState<{ tone: "danger" | "success"; text: string } | null>(null);
  const note = message && (
    <p role="status" style={{ margin: 0, fontSize: TYPE.small, color: message.tone === "danger" ? K.danger : K.success }}>
      {message.text}
    </p>
  );
  if (refunds.length === 0) {
    return (
      <div data-testid="refund-requests" data-count={0} style={{ display: "grid", gap: SPACE.xs }}>
        {note}
        <p style={{ margin: 0, fontSize: TYPE.small, color: K.muted }}>{tr("money.decisions.none")}</p>
      </div>
    );
  }
  return (
    <Section title={tr("money.decisions")} actions={<Badge tone="warning">{String(refunds.length)}</Badge>} testId="refund-requests">
      <div style={{ display: "grid", gap: 10 }}>
        {note}
        {refunds.map((r, i) => (
          <div key={r.refund_id} style={{ display: "grid", gap: SPACE.xs, minWidth: 0, ...(i > 0 ? { paddingTop: SPACE.md, borderTop: `1px solid ${K.line}` } : {}) }}>
            <span style={{ fontSize: TYPE.small, overflowWrap: "anywhere" }}>
              {r.client_name && <strong data-testid="refund-client">{r.client_name} · </strong>}
              {r.trip_id && <Link href={tripHref(r.trip_id, "money")}>{r.trip_title}</Link>}
              <span style={{ color: K.muted }}> · {r.invoice_number ?? tr("invoice.draftNumber")}</span>
            </span>
            <RefundActions refund={r} role={role} lang={lang} locale={locale} onMessage={(tone, text) => setMessage(text === null ? null : { tone, text })} />
          </div>
        ))}
      </div>
    </Section>
  );
}
