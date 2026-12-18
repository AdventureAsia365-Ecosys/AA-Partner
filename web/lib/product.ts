// web/lib/product.ts — AA-1437 (step 10b): the one product name of the agency app. The CRM said "AA Partner" in its
// sidebar, the Content studio "Adventure Asia · Partner Portal" in its own and "Content studio · Adventure Asia
// Partner" to screen readers, so an agency read two apps. Both shells, the studio's page title and the shared brand
// block (app/_kit/local/ProductBrand.tsx) read these constants; the name is a brand, the same in English and
// Vietnamese. Edge-safe (no imports).

/** The product, in full: page titles, the shells' accessible names. */
export const PRODUCT_NAME = "Adventure Asia Partner";

/** The two lines of the sidebar brand block: the company, then the product line under it. */
export const PRODUCT_BRAND = "Adventure Asia";
export const PRODUCT_LINE = "Partner";
