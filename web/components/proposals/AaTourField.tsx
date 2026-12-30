"use client";
// web/components/proposals/AaTourField.tsx — AA-1243: the builder AA drawer's tour field: the kit TourPicker over the
// agency's AA catalogue (GET /aa/catalog?priced=true: the tours of its AA assortment, each with its country, length and
// whether AA has an agency price for it now). This file only words an AA tour as a picker option; the box, the list and
// the keys are the kit's. An option holds no price, and agencies only ever see the tour title, never a supplier name.
import { useState } from "react";
import { Field, TourPicker, type TourOption } from "@/app/_kit";
import { DrawerError } from "@/components/proposals/BuilderAaPreview";
import { simulatedSuffix, useAaSimulatedLabels } from "@/components/useAaSimulatedLabels";
import type { CatalogTour } from "@/lib/aa";
import { bffSend } from "@/lib/bffClient";
import { builderErrorKey } from "@/lib/builder";
import { plural, t, type Lang } from "@/lib/i18n";

/** A catalogue tour with AA-1332's flag: true = AA has an agency price now, false = not yet, null = AA not reached. */
export type PickerTour = CatalogTour & { aa_priced?: boolean | null };

type AaTourOption = TourOption & { tour: PickerTour };

const QUERY_MAX = 80; // technical-constant: the API's own limit of `q`
const TEST_IDS = {
  box: "builder-aa-search", list: "builder-aa-tour", status: "builder-aa-picker-status", option: "builder-aa-tour-option",
};

/** The BFF path of one search (the term trimmed; empty = the first tours of the assortment). */
export function pickerSearchPath(query: string): string {
  return `aa/catalog?${new URLSearchParams({ q: query.trim(), priced: "true" })}`;
}

function pricedBadge(priced: PickerTour["aa_priced"], lang: Lang): TourOption["badge"] {
  if (priced === true) return { tone: "success", label: t(lang, "builder.picker.priced") };
  return priced === false ? { tone: "warning", label: t(lang, "builder.picker.unpriced") } : null;
}

/** An AA tour as a picker option: title, "VN · 5 days" and the agency price badge (none while AA is not reached). */
export function aaTourOption(tour: PickerTour, lang: Lang): AaTourOption {
  return {
    id: tour.source_id,
    title: tour.title,
    country: tour.country_code,
    length: tour.duration_days ? plural(lang, "aa.add.days", tour.duration_days) : null,
    badge: pricedBadge(tour.aa_priced, lang),
    tour,
  };
}

export function AaTourField({ lang, value, disabled, onChange }: {
  lang: Lang;
  value: PickerTour | null;
  disabled: boolean;
  /** The picked tour, or null once the text no longer names it. */
  onChange: (tour: PickerTour | null) => void;
}) {
  const [refusal, setRefusal] = useState<string | null>(null); // of the last search, until one answers
  const [listed, setListed] = useState<string[]>([]);
  const simulated = useAaSimulatedLabels(listed); // AA-1471

  async function search(term: string, signal: AbortSignal): Promise<AaTourOption[]> {
    const res = await bffSend<{ tours: PickerTour[] }>("GET", pickerSearchPath(term));
    if (signal.aborted) return [];
    if (!res.ok) {
      if (!res.redirecting) setRefusal(t(lang, builderErrorKey(res.detail)));
      throw new Error(res.detail);
    }
    setRefusal(null);
    setListed(res.data.tours.map((x) => x.source_id));
    return res.data.tours.map((x) => aaTourOption(x, lang));
  }

  return (
    <>
      <Field label={t(lang, "builder.picker.label")} hint={t(lang, "builder.picker.hint")}>
        <TourPicker<AaTourOption>
          value={value && aaTourOption(value, lang)}
          onChange={(option) => onChange(option?.tour ?? null)}
          search={search}
          describe={(option) => ({ ...option, title: option.title + simulatedSuffix(simulated, option.id) })}
          maxLength={QUERY_MAX}
          placeholder={t(lang, "builder.picker.placeholder")}
          disabled={disabled}
          testIds={TEST_IDS}
        />
      </Field>
      <DrawerError error={refusal} />
    </>
  );
}
