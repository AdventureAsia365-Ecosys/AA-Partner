// web/app/(studio)/portal-access/none/page.tsx
// AA-979 P2b — signed in with the partner pool, but CIS lists no Content studio membership for this account (403
// no_membership), or CIS could not be reached (?reason=unavailable: fail closed, nothing opens). No link back to the
// CRM home: for a person without a CRM agency the CRM sends them here again; signing out is the way on.
// AA-1129 (P1, S283 audit row 1): a person who IS a member of an active CRM agency (a CRM-only owner lands here from
// "/", which opens the Content studio) gets "Open the CRM" to /home; the rule above still holds for everyone else.
// AA-1261 (S309 decision D1): a CRM member never sees this refusal: the page sends them to their CRM work page
// instead (a studio link they followed, a bookmark). It stays for a person with no agency at all and for "unavailable".
// AA-1025 (S264): the CRM sign-in is shown (SignedInAs, live from the CRM web) and the support address is labelled as
// a contact (SupportContact): a bare info@ link here read as the signed-in account's address.
import Link from "next/link";
import { redirect } from "next/navigation";
import { AccessCard, linkStyle, SupportContact } from "../AccessCard";
import { SignedInAs } from "../SignedInAs";
import { SignOutButton } from "../SignOutButton";
import { K } from "@/app/_kit/core/tokens";
import { translator } from "@/app/_kit";
import { fetchMemberships } from "@/lib/crmApi";
import { CRM_HOME_PATH } from "@/lib/nav";
import { serverContext } from "@/lib/serverContext";
import { ACCESS_MESSAGES } from "../access.messages";

export const dynamic = "force-dynamic";

/** The person holds a role in at least one active CRM agency (the CRM's own GET memberships; any failure: no). */
async function hasCrmAgency(base: Awaited<ReturnType<typeof serverContext>>): Promise<boolean> {
  if (!base.session || !base.cfg.crmApiOrigin) return false;
  const ships = await fetchMemberships(base.cfg, base.session);
  return ships.ok && ships.data.some((m) => m.tenant_status === "active");
}

export default async function NoAccessPage({ searchParams }: { searchParams: Promise<{ reason?: string; next?: string }> }) {
  const { reason } = await searchParams;
  const unavailable = reason === "unavailable";
  const base = await serverContext();
  const t = translator(ACCESS_MESSAGES, base.lang);
  if (!unavailable && (await hasCrmAgency(base))) redirect(CRM_HOME_PATH);
  return (
    <AccessCard title={unavailable ? t("unavailableTitle") : t("noAccessTitle")} testId="portal-no-access">
      <SignedInAs />
      <p style={{ margin: 0, fontSize: 13.5, color: K.muted }}>
        {unavailable ? t("unavailableBody") : t("noAccessBody")}
      </p>
      <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        {unavailable && (
          <Link href="/portal/dashboard" style={linkStyle}>
            {t("tryAgain")}
          </Link>
        )}
        <SignOutButton />
      </div>
      <SupportContact />
    </AccessCard>
  );
}
