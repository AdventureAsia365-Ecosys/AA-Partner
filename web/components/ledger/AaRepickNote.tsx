"use client";
// web/components/ledger/AaRepickNote.tsx — AA-1466 (booking.b2b.v1 1.26): under an AA line whose price option AA no
// longer offers (before a hold). The line keeps its price and Hold is not offered; this note lists the prices AA offers
// the agency now for the tour (GET aa/products/{id}, live: opaque refs by their short code, AA's default marked) with
// the agency's own "from" price per person when its AA prices are readable (GET aa/tariff?source_id=, the same gate as
// the "Add AA item" form; a refusal shows no price), and how to pick one. Never who runs the tour.
import { useEffect, useState } from "react";
import { K, TYPE, space } from "@/app/_kit";
import { optionFromPrices, priceOptionCode, type AaBlock, type AaPriceOption, type AaProduct } from "@/lib/aa";
import type { TariffView } from "@/lib/aaTariff";
import { bffSend } from "@/lib/bffClient";
import { fmt } from "@/lib/i18n";

type Money = { amount: string; currency: string };

/** One option as the note lists it: "Price option 9F8E7D · AA's default · from 1,097.57 USD per person". */
export function repickLabel(option: AaPriceOption, price: Money | undefined, tr: (key: string) => string): string {
  return [
    fmt(tr("aa.option.label"), { code: priceOptionCode(option.price_option_ref) }),
    option.default ? tr("aa.option.default") : null,
    price ? fmt(tr("aa.option.from"), { amount: `${price.amount} ${price.currency}` }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function AaRepickNote({ aa, tr }: { aa: AaBlock; tr: (key: string) => string }) {
  const [options, setOptions] = useState<readonly AaPriceOption[] | null>(null);
  const [prices, setPrices] = useState<Map<string, Money>>(new Map());
  const sourceId = aa.tour_source_id;
  const currency = aa.currency ?? "";
  const active = Boolean(aa.price_option_withdrawn && sourceId);

  useEffect(() => {
    if (!active || !sourceId) return;
    let live = true;
    const query = /^[A-Z]{3}$/.test(currency) ? `?${new URLSearchParams({ currency })}` : "";
    void (async () => {
      const product = await bffSend<AaProduct>("GET", `aa/products/${encodeURIComponent(sourceId)}${query}`);
      if (!live || !product.ok) return;
      setOptions(product.data.price_options ?? []);
      if (!query) return;
      const tariff = await bffSend<TariffView>("GET", `aa/tariff?${new URLSearchParams({ currency, source_id: sourceId })}`);
      if (live && tariff.ok) setPrices(optionFromPrices(tariff.data.items, sourceId));
    })();
    return () => {
      live = false;
    };
  }, [active, sourceId, currency]);

  if (!active || options === null) return null;
  return (
    <span style={{ display: "grid", gap: space(0.5), color: K.muted, fontSize: TYPE.caption }} data-testid="aa-repick">
      {options.length === 0 ? (
        <span>{tr("aa.repick.none")}</span>
      ) : (
        <>
          <span>{tr("aa.repick.title")}</span>
          {options.map((o) => (
            <span key={o.price_option_ref} data-testid="aa-repick-option">
              {repickLabel(o, prices.get(o.price_option_ref), tr)}
            </span>
          ))}
          <span>{tr("aa.repick.how")}</span>
        </>
      )}
    </span>
  );
}
