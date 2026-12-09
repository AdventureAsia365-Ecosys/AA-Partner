// web/app/(studio)/portal-access/select/page.tsx
// AA-979 P2b — the Content studio's own agency chooser. AA-1261 (S309 decision D1): the CRM and the studio share ONE
// chooser, /select-agency (each agency once, with its CRM and studio roles); this address stays for old links and
// bookmarks and sends there with the studio page asked for, so the list holds the agencies with a studio.
import { redirect } from "next/navigation";
import { safeStudioNext } from "@/lib/studio/tenantSession";

export const dynamic = "force-dynamic";

export default async function SelectTenantPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  redirect(`/select-agency?manual=1&next=${encodeURIComponent(safeStudioNext(params.next))}`);
}
