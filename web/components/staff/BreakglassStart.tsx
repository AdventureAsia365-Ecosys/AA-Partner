"use client";
// web/components/staff/BreakglassStart.tsx — S-04 emergency access, L3 break-glass (AA-1019 on the AA-971 API), group
// crm-ops: the agency picked by NAME (GET breakglass/agencies, never a typed id), a reason code, a ticket and the minutes
// (AA-1341: the bounds and the length filled in come with the agencies: the database's CHECK and two settings), then a confirmation that says what happens (the owners are e-mailed, AA ops alerted, names stay hidden).
// No owner permission is needed, so the confirmation is the speed bump. An agency where the caller already holds a
// live session just opens; those are listed above the form (AA-1340: Today counts them).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, ConfirmModal, Field, Input, K, Select, SPACE, TYPE, useHydrated } from "@/app/_kit";
import { useDisplayZone } from "@/components/useDisplayZone";
import { formatInstant, type DateLocale } from "@/lib/dates";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  BREAKGLASS_REASONS,
  minutesValid,
  refusalKey,
  shortRef,
  ticketValid,
  type BreakglassAgency,
  type BreakglassMinutes,
  type BreakglassReason,
  type SessionView,
} from "@/lib/staffConsole";
import { staffSend } from "@/lib/staffClient";

export function BreakglassStart({
  agencies,
  minutes: range,
  lang,
  locale,
}: {
  agencies: BreakglassAgency[];
  minutes: BreakglassMinutes | null;
  lang: Lang;
  locale: DateLocale;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const zone = useDisplayZone(null);
  const tr = (key: string) => t(lang, key as MessageKey);
  const [tenantId, setTenantId] = useState("");
  const [reason, setReason] = useState<BreakglassReason | "">("");
  const [ticket, setTicket] = useState("");
  const [minutes, setMinutes] = useState(initialMinutes(range));
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agency = agencies.find((a) => a.tenant_id === tenantId) ?? null;
  const n = Number(minutes);

  if (agencies.length === 0) {
    return <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("staff.breakglass.none")}</p>;
  }

  function check(): string | null {
    if (!agency) return tr("staff.breakglass.pickAgency");
    if (!reason) return tr("staff.breakglass.reason");
    if (!ticketValid(ticket)) return tr("staff.support.ticketInvalid");
    if (!minutesOk(n, range)) return minutesLabel(range, tr);
    return null;
  }

  async function start() {
    setBusy(true);
    setError(null);
    const res = await staffSend<SessionView>("POST", "breakglass/sessions", {
      body: { tenant_id: tenantId, ticket_ref: ticket.trim(), reason_code: reason, ...minutesBody(range, n) },
    });
    setBusy(false);
    if (!res.ok) {
      setAsking(false);
      setError(tr(refusalKey(res.detail)));
      return;
    }
    router.push(`/staff/support/${tenantId}`);
  }

  return (
    <div style={{ display: "grid", gap: 12 }} data-testid="staff-breakglass" data-hydrated={hydrated ? "true" : undefined}>
      <LiveSessions agencies={agencies} lang={lang} locale={locale} zone={zone} />
      <BreakglassHelp range={range} tr={tr} />
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", alignItems: "end" }}>
        <Field label={tr("staff.breakglass.agency")} required>
          <Select
            value={tenantId}
            onChange={(e) => setTenantId(e.currentTarget.value)}
            placeholder={tr("staff.breakglass.pickAgency")}
            options={agencies.map((a) => ({
              value: a.tenant_id,
              label: `${agencyLabel(a, tr)}${a.agency_status === "locked" ? ` (${tr("staff.ops.locked")})` : ""}`,
            }))}
            style={{ maxWidth: "100%", minWidth: 0 }}
          />
        </Field>
        <Field label={tr("staff.breakglass.reason")} required>
          <Select
            value={reason}
            onChange={(e) => setReason(e.currentTarget.value as BreakglassReason)}
            placeholder={tr("staff.breakglass.reason")}
            options={BREAKGLASS_REASONS.map((r) => ({ value: r, label: tr(`staff.breakglass.reason.${r}`) }))}
            style={{ maxWidth: "100%", minWidth: 0 }}
          />
        </Field>
        <Field label={tr("staff.support.ticket")} hint={tr("staff.support.ticketHelp")} required>
          <Input value={ticket} onChange={(e) => setTicket(e.currentTarget.value)} maxLength={27} placeholder="INC-7" />
        </Field>
        <MinutesField range={range} value={minutes} onChange={setMinutes} tr={tr} />
      </div>
      {agency?.my_session_expires_at ? (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
          <span>{fmt(tr("staff.breakglass.mineUntil"), { time: formatInstant(agency.my_session_expires_at, locale, zone) })}</span>
          <Link href={`/staff/support/${agency.tenant_id}`} prefetch={false}>{tr("staff.support.open")} →</Link>
        </div>
      ) : (
        <div>
          <Button
            variant="danger"
            size="sm"
            disabled={!hydrated || busy}
            testId="staff-breakglass-start"
            onClick={() => {
              const problem = check();
              setError(problem);
              if (!problem) setAsking(true);
            }}
          >
            {tr("staff.breakglass.start")}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" data-testid="staff-breakglass-error" style={{ margin: 0, fontSize: 13, color: K.danger }}>
          {error}
        </p>
      )}
      <ConfirmModal
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={start}
        title={tr("staff.breakglass.confirmTitle")}
        body={fmt(tr("staff.breakglass.confirmBody"), { agency: agency ? agencyLabel(agency, tr) : "", n })}
        confirmLabel={tr("staff.breakglass.confirm")}
        destructive
        busy={busy}
        testId="staff-breakglass-confirm"
      />
    </div>
  );
}

/** The agency's name; without one, words and the short reference, so two unnamed agencies stay apart (AA-1340). */
function agencyLabel(a: BreakglassAgency, tr: (key: string) => string): string {
  return a.agency_name || `${tr("staff.agency.unnamed")} (${shortRef(a.tenant_id)})`;
}

/** AA-1340: the caller's live emergency sessions, each with its way in. */
function LiveSessions({ agencies, lang, locale, zone }: { agencies: BreakglassAgency[]; lang: Lang; locale: DateLocale; zone: string }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const live = agencies.filter((a) => a.my_session_expires_at);
  if (live.length === 0) return null;
  return (
    <ul data-testid="staff-breakglass-mine" style={{ margin: 0, padding: 0, display: "grid", gap: SPACE.sm, fontSize: TYPE.small }}>
      {live.map((a) => (
        <li key={a.tenant_id} style={{ listStyle: "none", display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap" }}>
          <strong style={{ color: K.ink }}>{agencyLabel(a, tr)}</strong>
          <span>{fmt(tr("staff.breakglass.mineUntil"), { time: formatInstant(a.my_session_expires_at!, locale, zone) })}</span>
          <Link href={`/staff/support/${a.tenant_id}`} prefetch={false}>{tr("staff.support.open")} →</Link>
        </li>
      ))}
    </ul>
  );
}

// AA-1341: the minutes bounds and the length filled in (crm-033 CHECK, platform settings) come from the API; from an
// API before it the form shows no minutes field and sends none (the API's default applies).
function initialMinutes(range: BreakglassMinutes | null): string {
  return range ? String(range.default) : "";
}

function minutesOk(n: number, range: BreakglassMinutes | null): boolean {
  return range === null || minutesValid(n, range);
}

function minutesLabel(range: BreakglassMinutes | null, tr: (key: string) => string): string {
  return range ? fmt(tr("staff.breakglass.minutes"), { min: range.min, max: range.max }) : "";
}

function minutesBody(range: BreakglassMinutes | null, n: number): { minutes?: number } {
  return range ? { minutes: n } : {};
}

function BreakglassHelp({ range, tr }: { range: BreakglassMinutes | null; tr: (key: string) => string }) {
  if (!range) return null;
  return <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{fmt(tr("staff.breakglass.help"), { min: range.min, max: range.max })}</p>;
}

function MinutesField({
  range,
  value,
  onChange,
  tr,
}: {
  range: BreakglassMinutes | null;
  value: string;
  onChange: (value: string) => void;
  tr: (key: string) => string;
}) {
  if (!range) return null;
  return (
    <Field label={minutesLabel(range, tr)} required>
      <Input
        type="number"
        inputMode="numeric"
        min={range.min}
        max={range.max}
        step={5}
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
      />
    </Field>
  );
}
