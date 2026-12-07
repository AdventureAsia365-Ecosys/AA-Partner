// web/app/app.webmanifest/route.ts — the installable agency app's web app manifest (AA-1386, CRM mobile Phase 0;
// lib/agencyApp.ts). Partner host only: lib/hosts.ts lists it among the public partner paths (a browser fetches a
// manifest without cookies) and the client and academy hosts answer 404 for it. Only an agency on preview links it
// (components/pwa/AgencyAppHead.tsx).
import { agencyManifest } from "@/lib/agencyApp";

export const dynamic = "force-dynamic";

export function GET() {
  return new Response(JSON.stringify(agencyManifest()), {
    headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
