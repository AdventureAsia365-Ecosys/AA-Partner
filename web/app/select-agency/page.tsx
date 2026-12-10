// web/app/select-agency/page.tsx — the agency chooser (AA-935), since AA-1261 the ONE chooser of the agency app: the
// CRM and the Content studio share it (the studio's own /portal-access/select now redirects here). Each agency is
// listed once with what the person holds there (CRM role, Content studio role; lib/landing.ts mergeAgencies), the
// one in use marked "Current"; each "Open" is a same-origin POST to /auth/agency, which checks the id against the same
// lists and opens the agency for both areas. A page asked for (`next`) narrows the list to the agencies that have its
// area (a studio deep link lists only agencies with a studio); when no agency has that area but one can be opened (a
// studio-only person following a CRM link), the one entry decides instead, as for the plain entry (/start). One agency
// and no ?manual -> the one entry (/start).
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { CenteredCard } from "@/components/CenteredCard";
import { Badge, EmptyState, ErrorState, K, Button, SPACE } from "@/app/_kit";
import { lockedNotice } from "@/lib/crmApi";
import { safeNext, withRefreshMarker } from "@/lib/hosts";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { chooserRows, START_PATH, type AgencyEntry } from "@/lib/landing";
import { loadAgencies } from "@/lib/openAgency";
import { isRevoked, refreshPath } from "@/lib/reauth";
import { serverContext } from "@/lib/serverContext";
import { accessValid } from "@/lib/session";

export const dynamic = "force-dynamic";

const STUDIO_ROLE: Record<string, MessageKey> = {
  owner: "select.studioOwner",
  editor: "select.studioEditor",
  viewer: "select.studioViewer",
};

export default async function SelectAgencyPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; manual?: string; _rf?: string; locked?: string }>;
}) {
  const params = await searchParams;
  const { next, self, start } = pathsOf(params.next);
  const { cfg, session, lang } = await serverContext();
  if (!cfg.authConfigured) redirect("/signed-out?reason=unavailable");
  if (!accessValid(session)) redirect(`/auth/refresh?next=${encodeURIComponent(self)}`);
  const view = await loadAgencies(cfg, session);
  // AA-1399: the person's sessions were ended (authenticator reset): end this one too, full sign-in (lib/reauth.ts).
  if (isRevoked(view.crm)) redirect(refreshPath(self, "session_revoked"));
  if (!view.crm.ok && view.agencies.length === 0) return <ApiError status={view.crm.status} retried={params._rf === "1"} self={self} lang={lang} />;
  const { area, open, rows, asked } = chooserFor(view.agencies, next, params, start);
  if (rows.length === 0) {
    // AA-1261: no agency of either kind. No redirect to the studio any more (the one entry decided already).
    return (
      <CenteredCard testId="crm-select-agency">
        <EmptyState title={t(lang, "select.none")} description={t(lang, "select.noneHelp")} action={<SignOutForm lang={lang} />} />
      </CenteredCard>
    );
  }
  const current = await currentAgencies(session.tid);
  return (
    <CenteredCard testId="crm-select-agency" wide>
      <LockedNotice lang={lang} show={lockedNotice(view.crm.ok ? view.crm.data : [], session.tid, params.locked)} />
      <ChooserHeader lang={lang} studio={area === "studio"} />
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: SPACE.sm }}>
        {rows.map((a) => (
          <AgencyRow key={a.tenantId} entry={a} lang={lang} next={asked} current={current.has(a.tenantId)} openable={open.includes(a)} />
        ))}
      </ul>
      <div style={{ marginTop: SPACE.lg }}>
        <SignOutForm lang={lang} />
      </div>
    </CenteredCard>
  );
}

/** The rows to show (lib/landing.ts chooserRows), or a redirect to the one entry: one agency and no ?manual, or no
 *  agency has the asked page's area (a studio-only person following a CRM link; a locked agency keeps its notice here,
 *  with the widened list). `asked`: the page the picks go to (none once widened). */
function chooserFor(agencies: readonly AgencyEntry[], next: string | null, params: { manual?: string; locked?: string }, start: string) {
  const { area, open, rows, widened } = chooserRows(agencies, next);
  if (widened && params.locked !== "1") redirect(START_PATH);
  const asked = widened ? null : next;
  if (open.length === 1 && !params.manual) redirect(asked ? start : START_PATH);
  return { area, open, rows, asked };
}

/** The page asked for (or none), this chooser's own address, and the one entry for it. */
function pathsOf(asked: string | undefined) {
  const next = asked ? safeNext(asked) : null;
  const query = next ? `next=${encodeURIComponent(next)}` : "";
  return { next, self: `/select-agency?manual=1${query ? `&${query}` : ""}`, start: `${START_PATH}${query ? `?${query}` : ""}` };
}

/** The agency in use: the CRM session's and the studio's (marked "Current"). */
async function currentAgencies(tid: string | null): Promise<Set<string>> {
  const studio = (await cookies()).get("cis_tenant_id")?.value;
  return new Set([tid, studio].filter((id): id is string => Boolean(id)));
}

function ChooserHeader({ lang, studio }: { lang: Lang; studio: boolean }) {
  return (
    <>
      <h1 style={{ margin: `0 0 ${SPACE.xs}`, fontSize: 18, color: K.ink }}>{t(lang, "select.title")}</h1>
      <p style={{ margin: `0 0 ${SPACE.lg}`, fontSize: 13, color: K.muted }}>{t(lang, studio ? "select.subtitleStudio" : "select.subtitle")}</p>
    </>
  );
}

/** The CRM API did not answer and no agency is known. A 401 right after a refresh (one-shot marker) shows the error
 *  instead of looping through /auth/refresh. */
function ApiError({ status, retried, self, lang }: { status: number; retried: boolean; self: string; lang: Lang }) {
  const refused = status === 401 && retried;
  if (status === 401 && !refused) redirect(`/auth/refresh?next=${encodeURIComponent(withRefreshMarker(self))}`);
  return (
    <CenteredCard testId="crm-select-agency">
      <ErrorState message={t(lang, refused ? "error.session" : "error.api")} />
    </CenteredCard>
  );
}

function SignOutForm({ lang }: { lang: Lang }) {
  return (
    <form action="/auth/sign-out" method="post">
      <Button type="submit" variant="ghost">
        {t(lang, "shell.signOut")}
      </Button>
    </form>
  );
}

/** AA-941: the agency the session had open is locked by AA. */
function LockedNotice({ lang, show }: { lang: Lang; show: boolean }) {
  if (!show) return null;
  return (
    <div
      role="status"
      data-testid="crm-agency-locked"
      style={{ margin: `0 0 ${SPACE.lg}`, padding: `${SPACE.sm} ${SPACE.md}`, borderRadius: 8, border: `1px solid ${K.line}`, background: K.accentTint }}
    >
      <div style={{ fontWeight: 600, color: K.danger }}>{t(lang, "locked.title")}</div>
      <div style={{ fontSize: 13, color: K.muted }}>{t(lang, "locked.help")}</div>
    </div>
  );
}

/** One agency: its name, what the person holds there (CRM role, Content studio role), "Current", and Open. */
function AgencyRow({ entry, lang, next, current, openable }: { entry: AgencyEntry; lang: Lang; next: string | null; current: boolean; openable: boolean }) {
  return (
    <li
      data-testid="agency-option"
      data-current={current ? "true" : undefined}
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: SPACE.md,
        padding: `${SPACE.sm} ${SPACE.md}`,
        border: `1px solid ${current ? K.accent : K.line}`,
        borderRadius: 8,
        background: K.card,
      }}
    >
      <div style={{ flex: "1 1 220px", minWidth: 0, display: "grid", gap: SPACE.xs }}>
        <AgencyName name={entry.name} current={current} lang={lang} />
        <AgencyAreas entry={entry} lang={lang} />
      </div>
      <OpenAgency tenantId={entry.tenantId} next={next} openable={openable} lang={lang} />
    </li>
  );
}

function AgencyName({ name, current, lang }: { name: string; current: boolean; lang: Lang }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
      <span style={{ fontWeight: 600, color: K.ink, overflowWrap: "anywhere" }}>{name}</span>
      {current && (
        <span data-testid="agency-current">
          <Badge tone="accent" dot={false}>
            {t(lang, "select.current")}
          </Badge>
        </span>
      )}
    </div>
  );
}

/** "CRM · Owner | Content studio · Editor": what the person holds in this agency. */
function AgencyAreas({ entry, lang }: { entry: AgencyEntry; lang: Lang }) {
  const parts: string[] = [];
  if (entry.crmRole) parts.push(`${t(lang, "select.areaCrm")} · ${t(lang, `role.${entry.crmRole}` as MessageKey)}`);
  if (entry.studioRole) parts.push(`${t(lang, "select.areaStudio")} · ${studioRoleLabel(entry.studioRole, lang)}`);
  return (
    <div style={{ fontSize: 12, color: K.muted }} data-testid="agency-areas">
      {parts.join(" | ")}
    </div>
  );
}

function studioRoleLabel(role: string, lang: Lang): string {
  return Object.hasOwn(STUDIO_ROLE, role) ? t(lang, STUDIO_ROLE[role]) : role;
}

/** Open: a same-origin POST to /auth/agency with the page asked for ("" = the work page); a locked agency has none. */
function OpenAgency({ tenantId, next, openable, lang }: { tenantId: string; next: string | null; openable: boolean; lang: Lang }) {
  if (!openable) return <span style={{ fontSize: 12, color: K.danger, fontWeight: 600 }}>{t(lang, "select.locked")}</span>;
  return (
    <form action="/auth/agency" method="post">
      <input type="hidden" name="tenant_id" value={tenantId} />
      <input type="hidden" name="next" value={next ?? ""} />
      <Button type="submit" variant="primary">
        {t(lang, "select.open")}
      </Button>
    </form>
  );
}
