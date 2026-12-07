// web/components/pwa/AgencyAppHead.tsx — AA-1386 (CRM mobile Phase 0): the head tags that make the agency app
// installable ("Add to Home Screen" on iPhone, "Install app" on Android) for an agency on preview only (preview
// feature "home.installable-app", the agency's own crm.release.preview, off by default; lib/preview.ts). React hoists
// <link> and <meta> into the document head. With the switch off nothing is rendered: iPhone then adds a plain bookmark
// that opens in Safari, Android offers no install.
import { AGENCY_APP_SHORT_NAME, AGENCY_APPLE_TOUCH_ICON, AGENCY_MANIFEST_PATH, THEME_COLOR } from "@/lib/agencyApp";
import { previewOn } from "@/lib/preview";

export function AgencyAppHead({ me }: { me: { preview?: boolean } | null | undefined }) {
  if (!previewOn(me, "home.installable-app")) return null;
  return (
    <>
      <link rel="manifest" href={AGENCY_MANIFEST_PATH} />
      <link rel="apple-touch-icon" href={AGENCY_APPLE_TOUCH_ICON} />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-title" content={AGENCY_APP_SHORT_NAME} />
      <meta name="apple-mobile-web-app-status-bar-style" content="default" />
      <meta name="theme-color" content={THEME_COLOR} />
    </>
  );
}
