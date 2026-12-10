// web/lib/money.ts
// AA-1248 (S300 UI audit P2-14) — money on a CRM page goes through the kit money rule (core/format.ts formatMoney:
// "1,845.00 USD", the currency's own minor units, "—" for an empty value). The CRM pages carry a date locale
// ("en-AU", "vi-VN", lib/dates.ts); the kit rule takes the UI language, which sets the digit grouping. No React here.
import type { Lang as UiLang } from "@/app/_kit/core/i18n";

/** The UI language whose digit grouping a CRM page locale reads money in ("vi-VN" -> "vi", every other -> "en"). */
export function moneyLang(locale: string | null | undefined): UiLang {
  return (locale ?? "").toLowerCase().startsWith("vi") ? "vi" : "en";
}
