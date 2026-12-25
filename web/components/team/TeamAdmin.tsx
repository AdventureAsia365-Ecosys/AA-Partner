"use client";
// web/components/team/TeamAdmin.tsx — A-18 Team & roles for the agency owner (AA-939, card CRM-11; design v3 §4.6):
// the plan line (seats used of the plan's limit), invite by e-mail with a role, pending invitations (masked address,
// expiry, revoke), members (invited address or short id, role, status, open trips; change role, remove), and the
// reassign queue (R8: open trips of removed members, moved to an active member). Every call goes through the BFF
// allow-list; the API checks the permission matrix and keeps the last owner (409 last_owner).
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Badge, Button, DataTable, EmptyState, K, LoadError, SPACE, space, TYPE, useHydrated } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { useConfirm } from "@/components/useConfirm";
import { useUnsavedFlag } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { formatDate, type DateLocale } from "@/lib/dates";
import { fmt, type Lang, type MessageKey, t } from "@/lib/i18n";
import type { Role } from "@/lib/nav";
import { memberLabel, reassignTargets, roleSeq, seatsLeft, teamError, type ReassignQueue, type TeamInvitation, type TeamMember, type TeamPage } from "@/lib/team";

const ROLES: Role[] = ["owner", "agent", "assistant"];

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "7px 9px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  boxSizing: "border-box",
};

/** AA-1437: the CRM add-on level and its seats (never "the plan"), with the link to the one Plan and billing page. */
function PlanPanel({ plan, lang, planHref }: { plan: TeamPage["plan"]; lang: Lang; planHref?: string | null }) {
  return (
    <Panel title={t(lang, "team.plan")} testId="team-plan">
      <p style={{ margin: 0, fontSize: 13.5, color: K.ink }}>
        {t(lang, `team.plan.${plan.plan}` as MessageKey)} ·{" "}
        {t(lang, "team.seats").replace("{used}", String(plan.seats_used)).replace("{limit}", String(plan.member_limit))}
      </p>
      {planHref && (
        <p style={{ margin: 0, marginTop: space(2), fontSize: TYPE.small }}>
          <a href={planHref} data-testid="team-plan-page-link">{t(lang, "plan.page")}</a>
        </p>
      )}
    </Panel>
  );
}

/** AA-1437: `planHref` is the one Plan and billing page (lib/plan.ts planPageHref); the panel names the CRM add-on
 *  level, never "the plan", and links there. */
export function TeamAdmin({ page, queue, lang, locale, planHref }: {
  page: TeamPage; queue: ReassignQueue | null; lang: Lang; locale: DateLocale; planHref?: string | null;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  useUnsavedFlag(email.trim() !== "");
  const [role, setRole] = useState<Role>("agent");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [roleReset, setRoleReset] = useState(0);

  async function send(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, done?: MessageKey) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await bffSend(method, path, body);
    setBusy(false);
    if (!res.ok) {
      const known = teamError(res.detail);
      setError(t(lang, known ? (`team.error.${known}` as MessageKey) : "trip.error"));
      return false;
    }
    if (done) setNotice(t(lang, done));
    router.refresh();
    return true;
  }

  // Server-rendered first: until React attaches the handlers a click does nothing, so the buttons wait for hydration
  // and the root carries data-hydrated="true" (the E2E waits for it, as on the trip page).
  const hydrated = useHydrated();
  const left = seatsLeft(page.plan);
  const fromMembers = Array.from(new Set(queue?.trips.map((tr) => tr.from_member_id) ?? []));
  const byId = new Map(page.members.map((m) => [m.member_id, m]));
  const seq = roleSeq(page.members); // AA-1129: "Agent 2" for a member with no invitation address, never an id
  const label = (m: TeamMember) => memberLabel(m, lang, seq.get(m.member_id));
  const { confirm, dialog } = useConfirm();

  // AA-1218: a role change, a removal and a revoked invitation name the person and wait for a confirm. A role change
  // is not an Undo toast: an owner who demotes themself could not undo it.
  async function changeRole(m: TeamMember, next: Role) {
    if (next === m.role) return;
    const vars = { name: label(m), from: t(lang, `role.${m.role}` as MessageKey), to: t(lang, `role.${next}` as MessageKey) };
    const ok = await confirm({
      title: fmt(t(lang, "team.confirm.roleTitle"), vars),
      body: t(lang, m.is_me ? "team.confirm.roleSelfBody" : "team.confirm.roleBody"),
      confirmLabel: t(lang, "team.confirm.roleAction"),
      destructive: m.is_me || m.role === "owner",
      testId: "team-role-confirm",
    });
    // The select is controlled by the saved role, which did not change: on a cancel (or a refusal) a fresh select shows
    // the saved role again, so the page never shows a role the person does not have and the same choice can be made again.
    if (ok === null || !(await send("PATCH", `team/members/${m.member_id}`, { role: next }, "team.roleChanged"))) setRoleReset((n) => n + 1);
  }

  async function removeMember(m: TeamMember) {
    const ok = await confirm({
      title: fmt(t(lang, "team.confirm.removeTitle"), { name: label(m) }),
      body: t(lang, "team.removeConfirm"),
      confirmLabel: t(lang, "team.remove"),
      destructive: true,
      testId: "team-remove-confirm",
    });
    if (ok !== null) await send("POST", `team/members/${m.member_id}/remove`, undefined, "team.removed");
  }

  // AA-1397: the owner resets a member's lost authenticator app (never their own: Settings > Your password).
  async function resetAuthenticator(m: TeamMember) {
    const ok = await confirm({
      title: fmt(t(lang, "team.confirm.mfaResetTitle"), { name: label(m) }),
      body: t(lang, "team.confirm.mfaResetBody"),
      confirmLabel: t(lang, "team.mfaReset"),
      destructive: true,
      testId: "team-mfa-reset-confirm",
    });
    if (ok !== null) await send("POST", `team/members/${m.member_id}/authenticator-reset`, undefined, "team.mfaResetDone");
  }

  async function revokeInvitation(i: TeamInvitation) {
    const ok = await confirm({
      title: fmt(t(lang, "team.confirm.revokeTitle"), { email: i.email_masked }),
      body: t(lang, "team.confirm.revokeBody"),
      confirmLabel: t(lang, "team.revoke"),
      destructive: true,
      testId: "team-revoke-confirm",
    });
    if (ok !== null) await send("DELETE", `team/invitations/${i.invitation_id}`, undefined, "team.revoked");
  }

  const memberColumns: ColumnDef<TeamMember, unknown>[] = [
    {
      id: "member",
      header: t(lang, "team.member"),
      accessorFn: (m) => label(m),
      cell: ({ row }) => (
        <span style={{ overflowWrap: "anywhere", maxWidth: 280, display: "inline-block" }}>
          {label(row.original)}
          {row.original.is_me && <span style={{ color: K.muted }}> · {t(lang, "team.you")}</span>}
        </span>
      ),
    },
    {
      id: "role",
      header: t(lang, "team.role"),
      accessorFn: (m) => m.role,
      cell: ({ row }) => {
        const m = row.original;
        return m.status === "disabled" ? (
          t(lang, `role.${m.role}` as MessageKey)
        ) : (
          <select
            key={roleReset}
            aria-label={t(lang, "team.role")}
            value={m.role}
            disabled={busy || !hydrated}
            onChange={(e) => void changeRole(m, e.target.value as Role)}
            style={field}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {t(lang, `role.${r}` as MessageKey)}
              </option>
            ))}
          </select>
        );
      },
    },
    {
      id: "status",
      header: t(lang, "team.status"),
      accessorFn: (m) => m.status,
      cell: ({ row }) => (
        <Badge tone={row.original.status === "active" ? "success" : row.original.status === "invited" ? "info" : "neutral"}>
          {t(lang, `team.status.${row.original.status}` as MessageKey)}
        </Badge>
      ),
    },
    { id: "trips", header: t(lang, "team.openTrips"), accessorFn: (m) => m.open_trips, meta: { align: "right" } },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      meta: { align: "right", hideLabelOnCard: true },
      cell: ({ row }) =>
        row.original.status !== "disabled" && (
          <span style={{ display: "inline-flex", gap: SPACE.xs, flexWrap: "wrap", justifyContent: "flex-end" }}>
            {row.original.status === "active" && !row.original.is_me ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || !hydrated}
                onClick={() => void resetAuthenticator(row.original)}
                testId={`team-mfa-reset-${row.original.member_id}`}
              >
                {t(lang, "team.mfaReset")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="danger"
              disabled={busy || !hydrated}
              onClick={() => void removeMember(row.original)}
            >
              {t(lang, "team.remove")}
            </Button>
          </span>
        ),
    },
  ];

  return (
    <div style={{ display: "grid", gap: 14 }} data-testid="team-admin" data-hydrated={hydrated ? "true" : undefined}>
      <PlanPanel plan={page.plan} lang={lang} planHref={planHref} />

      <Panel title={t(lang, "team.invite")} testId="team-invite">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (email.trim() && (await send("POST", "team/invitations", { email: email.trim(), role }, "team.invited"))) setEmail("");
          }}
          style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}
        >
          <label style={{ display: "grid", gap: 4, fontSize: 13, flex: "1 1 240px" }}>
            {t(lang, "team.email")}
            <input
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={254}
              style={{ ...field, width: "100%" }}
              data-testid="team-invite-email"
            />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
            {t(lang, "team.role")}
            <select value={role} onChange={(e) => setRole(e.target.value as Role)} style={field} data-testid="team-invite-role">
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(lang, `role.${r}` as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" variant="primary" disabled={busy || !hydrated || !email.trim() || left === 0}>
            {t(lang, "team.sendInvite")}
          </Button>
        </form>
        <p style={{ margin: "8px 0 0", fontSize: 12.5, color: K.muted }}>{t(lang, "team.inviteHelp")}</p>
        {left === 0 && <p style={{ margin: "6px 0 0", fontSize: 12.5, color: K.amber }}>{t(lang, "team.error.member_limit_reached")}</p>}
      </Panel>

      {(error || notice) && (
        <p role={error ? "alert" : "status"} style={{ margin: 0, fontSize: 13, color: error ? K.danger : K.ink }} data-testid="team-message">
          {error ?? notice}
        </p>
      )}

      {page.invitations.length > 0 && (
        <Panel title={t(lang, "team.pending")} testId="team-invitations">
          {/* AA-1008 (S6f): the kit DataTable (no raw <table> in page code). */}
          <DataTable<TeamInvitation>
            data={page.invitations}
            columns={[
              { id: "email", header: t(lang, "team.email"), accessorFn: (i) => i.email_masked, cell: ({ row }) => <span style={{ overflowWrap: "anywhere" }}>{row.original.email_masked}</span> },
              { id: "role", header: t(lang, "team.role"), accessorFn: (i) => t(lang, `role.${i.role}` as MessageKey) },
              {
                id: "expires",
                header: t(lang, "team.expires"),
                accessorFn: (i) => i.expires_at,
                cell: ({ row }) => (
                  <span style={{ whiteSpace: "nowrap" }}>
                    {formatDate(row.original.expires_at, locale)}
                    {row.original.status === "claimed" && (
                      <span style={{ marginLeft: 6 }}>
                        <Badge tone="info">{t(lang, "team.opened")}</Badge>
                      </span>
                    )}
                  </span>
                ),
              },
              {
                id: "actions",
                header: "",
                enableSorting: false,
                meta: { align: "right", hideLabelOnCard: true },
                cell: ({ row }) => (
                  <Button size="sm" variant="ghost" disabled={busy || !hydrated} onClick={() => void revokeInvitation(row.original)}>
                    {t(lang, "team.revoke")}
                  </Button>
                ),
              },
            ]}
            tableId="crm-team-invitations"
            getRowId={(i) => i.invitation_id}
            searchable={false}
            paginate={false}
            compact
          />
        </Panel>
      )}

      <Panel title={t(lang, "team.members")} testId="team-members">
        {page.members.length === 0 ? (
          <EmptyState title={t(lang, "team.members")} description={t(lang, "team.noMembers")} />
        ) : (
          <DataTable<TeamMember>
            data={page.members}
            columns={memberColumns}
            tableId="crm-team-members"
            getRowId={(m) => m.member_id}
            rowTestId={() => "team-member-row"}
            searchable={false}
            paginate={false}
            compact
          />
        )}
      </Panel>

      <Panel title={t(lang, "team.queue")} testId="team-reassign">
        {/* AA-1221: null = the read failed; "Nothing to reassign" only after a successful read. */}
        {queue === null ? (
          <LoadError bare what={t(lang, "loadError.reassign")} onRetry={() => router.refresh()} testId="team-reassign-error" />
        ) : queue.trips.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{t(lang, "team.queueEmpty")}</p>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {fromMembers.map((from) => {
              const trips = queue.trips.filter((tr) => tr.from_member_id === from);
              const options = reassignTargets(page.members, from);
              const target = targets[from] ?? options[0]?.member_id ?? "";
              const who = byId.get(from);
              return (
                <div key={from} style={{ display: "grid", gap: 6 }}>
                  <strong style={{ fontSize: 13, color: K.ink, overflowWrap: "anywhere" }}>
                    {who ? label(who) : t(lang, "reports.formerMember")} ·{" "}
                    {t(lang, "team.queueCount")
                      .replace("{trips}", String(trips.length))
                      .replace("{clients}", String(queue.clients_by_member[from] ?? 0))}
                  </strong>
                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                    {trips.map((tr) => (
                      <li key={tr.trip_id}>
                        <a href={`/pipeline/${tr.trip_id}`}>{tr.title}</a> · {t(lang, `stage.${tr.stage}` as MessageKey)}
                      </li>
                    ))}
                  </ul>
                  <span style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <select
                      aria-label={t(lang, "team.reassignTo")}
                      value={target}
                      onChange={(e) => setTargets({ ...targets, [from]: e.target.value })}
                      style={field}
                    >
                      {options.map((o) => (
                        <option key={o.member_id} value={o.member_id}>
                          {label(o)}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || !hydrated || !target}
                      onClick={() => void send("POST", "team/reassign", { from_member_id: from, to_member_id: target }, "team.reassigned")}
                    >
                      {t(lang, "team.reassign")}
                    </Button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
      {dialog}
    </div>
  );
}
