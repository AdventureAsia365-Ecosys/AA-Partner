// web/app/select-agency/page.tsx — the agency chooser (AA-935), since AA-1261 the ONE chooser of the agency app: the
// CRM and the Content studio share it (the studio's own /portal-access/select now redirects here). Each agency is
// listed once with what the person holds there (CRM role, Content studio role; lib/landing.ts mergeAgencies), the
// one in use marked "Current"; each "Open" is a same-origin POST to /auth/agency, which checks the id against the same
// lists and opens the agency for both areas. A page asked for (`next`) narrows the list to the agencies that have its
// area (a studio deep link lists only agencies with a studio). One agency and no ?manual -> the one entry (/start).
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { CenteredCard } from "@/components/CenteredCard";
import { Badge, EmptyState, ErrorState, K, Button, SPACE } from "@/app/_kit";
import { lockedNotice } from "@/lib/crmApi";
import { safeNext, withRefreshMarker } from "@/lib/hosts";
import { t, type Lang, type MessageKey } from "@/lib/i18n";
import { areaOfPath, choices, START_PATH, type AgencyEntry } from "@/lib/landing";
import { loadAgencies } from "@/lib/openAgency";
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
  const next = params.next ? safeNext(params.next) : null;
  const { cfg, session, lang } = await serverContext();
  if (!cfg.authConfigured) redirect("/signed-out?reason=unavailable");
  const self = `/select-agency?manual=1${next ? `&next=${encodeURIComponent(next)}` : ""}`;
  if (!accessValid(session)) redirect(`/auth/refresh?next=${encodeURIComponent(self)}`);
  const view = await loadAgencies(cfg, session);
  if (!view.crm.ok && view.agencies.length === 0) {
    // A 401 right after a refresh (one-shot marker) shows the error instead of looping through /auth/refresh.
    const refused = view.crm.status === 401 && params._rf === "1";
    if (view.crm.status === 401 && !refused) redirect(`/auth/refresh?next=${encodeURIComponent(withRefreshMarker(self))}`);
    return (
      <CenteredCard testId="crm-select-agency">
        <ErrorState message={t(lang, refused ? "error.session" : "error.api")} />
      </CenteredCard>
    );
  }
  const area = next ? areaOfPath(next.split("?")[0]) : null;
  const open = choices(view.agencies, next);
  // A locked CRM agency stays listed (as locked) unless the page asked for is a studio page.
  const rows = view.agencies.filter((a) => open.includes(a) || (area !== "studio" && a.crmRole && a.crmStatus !== "active"));
  if (open.length === 1 && !params.manual) redirect(`${START_PATH}${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  const signOut = (
    <form action="/auth/sign-out" method="post">
      <Button type="submit" variant="ghost">
        {t(lang, "shell.signOut")}
      </Button>
    </form>
  );
  if (rows.length === 0) {
    // AA-1261: no agency of either kind. No redirect to the studio any more (the one entry decided already).
    return (
      <CenteredCard testId="crm-select-agency">
        <EmptyState title={t(lang, "select.none")} description={t(lang, "select.noneHelp")} action={signOut} />
      </CenteredCard>
    );
  }
  const jar = await cookies();
  const current = new Set([session.tid, jar.get("cis_tenant_id")?.value].filter(Boolean));
  const crmList = view.crm.ok ? view.crm.data : [];
  const locked = lockedNotice(crmList, session.tid, params.locked);
  return (
    <CenteredCard testId="crm-select-agency" wide>
      {locked && (
        <div
          role="status"
          data-testid="crm-agency-locked"
          style={{ margin: `0 0 ${SPACE.lg}`, padding: `${SPACE.sm} ${SPACE.md}`, borderRadius: 8, border: `1px solid ${K.line}`, background: K.accentTint }}
        >
          <div style={{ fontWeight: 600, color: K.danger }}>{t(lang, "locked.title")}</div>
          <div style={{ fontSize: 13, color: K.muted }}>{t(lang, "locked.help")}</div>
        </div>
      )}
      <h1 style={{ margin: `0 0 ${SPACE.xs}`, fontSize: 18, color: K.ink }}>{t(lang, "select.title")}</h1>
      <p style={{ margin: `0 0 ${SPACE.lg}`, fontSize: 13, color: K.muted }}>
        {t(lang, area === "studio" ? "select.subtitleStudio" : "select.subtitle")}
      </p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: SPACE.sm }}>
        {rows.map((a) => (
          <AgencyRow key={a.tenantId} entry={a} lang={lang} next={next} current={current.has(a.tenantId)} openable={open.includes(a)} />
        ))}
      </ul>
      <div style={{ marginTop: SPACE.lg }}>{signOut}</div>
    </CenteredCard>
  );
}

/** One agency: its name, what the person holds there (CRM role, Content studio role), "Current", and Open. */
function AgencyRow({ entry, lang, next, current, openable }: { entry: AgencyEntry; lang: Lang; next: string | null; current: boolean; openable: boolean }) {
  const studioRole = entry.studioRole && Object.hasOwn(STUDIO_ROLE, entry.studioRole) ? t(lang, STUDIO_ROLE[entry.studioRole]) : entry.studioRole;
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
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
          <span style={{ fontWeight: 600, color: K.ink, overflowWrap: "anywhere" }}>{entry.name}</span>
          {current && (
            <span data-testid="agency-current">
              <Badge tone="accent" dot={false}>
                {t(lang, "select.current")}
              </Badge>
            </span>
          )}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, fontSize: 12, color: K.muted }} data-testid="agency-areas">
          {entry.crmRole && (
            <span>
              {t(lang, "select.areaCrm")} · {t(lang, `role.${entry.crmRole}` as MessageKey)}
            </span>
          )}
          {entry.crmRole && entry.studioRole && <span aria-hidden>|</span>}
          {entry.studioRole && (
            <span>
              {t(lang, "select.areaStudio")} · {studioRole}
            </span>
          )}
        </div>
      </div>
      {openable ? (
        <form action="/auth/agency" method="post">
          <input type="hidden" name="tenant_id" value={entry.tenantId} />
          <input type="hidden" name="next" value={next ?? ""} />
          <Button type="submit" variant="primary">
            {t(lang, "select.open")}
          </Button>
        </form>
      ) : (
        <span style={{ fontSize: 12, color: K.danger, fontWeight: 600 }}>{t(lang, "select.locked")}</span>
      )}
    </li>
  );
}
