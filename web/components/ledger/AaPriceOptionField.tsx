"use client";
// web/components/ledger/AaPriceOptionField.tsx — AA-1456 (booking.b2b.v1 1.24): the "Price" choice of the "Add AA
// item" form for a tour AA offers at more than one price. Each option by its short code, AA's default marked, and the
// agency's own "from" price per person when its AA prices are readable (GET aa/tariff?source_id=, the AA prices page's
// gate; a refusal shows no price). Never who runs the tour: the CRM only has the opaque ref.
import { useState } from "react";
import { Field, Select, TEXT } from "@/app/_kit";
import { defaultPriceOption, optionFromPrices, priceOptionCode, type AaPriceOption, type AaProduct } from "@/lib/aa";
import type { TariffView } from "@/lib/aaTariff";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";

type Money = { amount: string; currency: string };

/** The picked option and the per-option prices of the tour the form loaded. */
export function useAaPriceOptions() {
  const [picked, setPicked] = useState("");
  const [prices, setPrices] = useState<Map<string, Money>>(new Map());

  async function reset(product: AaProduct, sourceId: string, currency: string) {
    setPicked(defaultPriceOption(product.price_options));
    setPrices(new Map());
    if ((product.price_options?.length ?? 0) < 2 || !/^[A-Z]{3}$/.test(currency)) return;
    const res = await bffSend<TariffView>("GET", `aa/tariff?${new URLSearchParams({ currency, source_id: sourceId })}`);
    if (res.ok) setPrices(optionFromPrices(res.data.items, sourceId));
  }

  return { picked, setPicked, prices, reset };
}

function optionLabel(option: AaPriceOption, price: Money | undefined, tr: (key: string) => string): string {
  return [
    fmt(tr("aa.option.label"), { code: priceOptionCode(option.price_option_ref) }),
    option.default ? tr("aa.option.default") : null,
    price ? fmt(tr("aa.option.from"), { amount: `${price.amount} ${price.currency}` }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function AaPriceOptionField({
  options,
  picked,
  prices,
  onPick,
  lang,
}: {
  options: readonly AaPriceOption[] | null;
  picked: string;
  prices: Map<string, Money>;
  onPick: (ref: string) => void;
  lang: Lang;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  if (options === null) return null;
  if (options.length === 0) {
    return (
      <p role="status" style={{ ...TEXT.small, margin: 0 }} data-testid="aa-no-price-option">
        {tr("aa.add.noOption")}
      </p>
    );
  }
  return (
    <Field label={tr("aa.add.option")} hint={options.length > 1 ? tr("aa.add.optionHint") : undefined}>
      <Select
        size="sm"
        value={picked}
        onChange={(e) => onPick(e.target.value)}
        data-testid="aa-price-option"
        options={options.map((o) => ({ value: o.price_option_ref, label: optionLabel(o, prices.get(o.price_option_ref), tr) }))}
      />
    </Field>
  );
}
