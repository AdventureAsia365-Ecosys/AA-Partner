// web/app/_kit/local/ProductBrand.tsx — AA-1437 (step 10b): the one brand block at the top of both agency sidebars,
// the CRM's (CrmShell) and the Content studio's (studio/PortalSidebar): the Adventure Asia logo, "Adventure Asia" and
// the product line "PARTNER" under it (lib/product.ts). Before, the CRM showed "AA Partner" and the studio "Partner
// Portal", so one agency read two products. Local kit (not core): only this app has the two shells. K tokens only.
import { K, LOGO_SRC, serif, space, TYPE } from "@/app/_kit";
import { PRODUCT_BRAND, PRODUCT_LINE } from "@/lib/product";

/** The logo and the two lines. `labelProps` marks the text part (the studio's collapsed rail hides it). */
export function ProductBrand({ labelProps }: { labelProps?: Record<string, string> }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={LOGO_SRC} alt="" width={38} height={24} style={{ width: 38, height: "auto", flexShrink: 0, display: "block" }} />
      <span {...labelProps} data-testid="product-brand" style={{ minWidth: 0 }}>
        <span style={{ display: "block", fontFamily: serif, fontSize: TYPE.body, fontWeight: 500, color: K.sideTitle, letterSpacing: "-0.01em", lineHeight: 1.2 }}>
          {PRODUCT_BRAND}
        </span>
        {/* AA-1230 (label in name): a space between the two lines, so the text reads "Adventure Asia Partner". */}
        {" "}
        <span style={{ display: "block", fontSize: TYPE.caption, textTransform: "uppercase", letterSpacing: "0.18em", color: K.accent, fontWeight: 600, marginTop: space(0.5) }}>
          {PRODUCT_LINE}
        </span>
      </span>
    </>
  );
}
