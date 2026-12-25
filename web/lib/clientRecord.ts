// web/lib/clientRecord.ts
// AA-1337 — the pure rules of the client record (A-07): which tab a URL opens, what the identity form starts with and
// which of its fields are sent. A field the member cannot see (masked, not revealed on this page) is never sent empty
// and never as mask characters: it stays as it is unless a real value is typed. No React, no window.
//
//   clientTabFrom("documents") → "documents";  clientTabFrom("nope") → "overview"
//   identityChanges({ display_name: "Mira" }, { display_name: "Mira", phone: "" }) → {}

/** The tabs, in strip order. */
export const CLIENT_TABS = ["overview", "travel", "relations", "documents"] as const;
export type ClientTab = (typeof CLIENT_TABS)[number];

/** The query param that holds the open tab (kit Tabs `urlParam`). */
export const CLIENT_TAB_PARAM = "tab";

export function clientTabFrom(value: string | string[] | null | undefined): ClientTab {
  const v = Array.isArray(value) ? value[0] : value;
  return (CLIENT_TABS as readonly string[]).includes(v ?? "") ? (v as ClientTab) : "overview";
}

/** The F1 fields an agency member edits on the record (the display name included). */
export const IDENTITY_FIELDS = [
  "display_name", "given_name", "family_name", "email", "phone", "dob", "nationality", "passport_no", "passport_expiry",
  "passport_country", "emergency_contact",
] as const;
export type IdentityField = (typeof IDENTITY_FIELDS)[number];
/** The fields the member can see now: the display name, and what they revealed on this page. */
export type KnownIdentity = Partial<Record<IdentityField, string>>;

/** Only mask characters ("••••"): never a value. A bullet inside other text is a value ("Ana • 0901 234 567"). */
const MASK_ONLY = /^[•*·●\s]+$/;
/** The API's own mask of a passport number: bullets and its last three characters ("•••• 123"). */
const MASKED_PASSPORT = /^[•●]{2,}\s*\S{0,3}$/;
const isMask = (f: IdentityField, typed: string) => MASK_ONLY.test(typed) || (f === "passport_no" && MASKED_PASSPORT.test(typed));

/**
 * The PATCH body of the identity form. A known field is sent when it differs from what was shown (cleared → null);
 * a hidden field only when a real value was typed. The display name is never cleared (the form asks for one).
 */
export function identityChanges(known: KnownIdentity, draft: KnownIdentity): Partial<Record<IdentityField, string | null>> {
  const changes: Partial<Record<IdentityField, string | null>> = {};
  for (const f of IDENTITY_FIELDS) {
    const typed = (draft[f] ?? "").trim();
    if (typed && isMask(f, typed)) continue;
    const shown = known[f]?.trim();
    if (typed) {
      if (typed !== shown) changes[f] = typed;
    } else if (shown && f !== "display_name") {
      changes[f] = null;
    }
  }
  return changes;
}

export type HealthCodes = { dietary: string[]; mobility: string[]; medical: string[] };

/** A revealed health value as the form's ticks (anything missing is an empty group). */
export function healthCodes(value: unknown): HealthCodes {
  const v = (value && typeof value === "object" ? value : {}) as Partial<Record<keyof HealthCodes, unknown>>;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((c): c is string => typeof c === "string") : []);
  return { dietary: list(v.dietary), mobility: list(v.mobility), medical: list(v.medical) };
}
