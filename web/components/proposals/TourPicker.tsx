"use client";
// web/components/proposals/TourPicker.tsx — AA-1332 (S300 UI audit T5, P3-P05): the builder AA drawer's tour picker.
// One searchable combobox over the agency's AA catalogue (GET /aa/catalog?priced=true: the tours of its AA assortment,
// each with its country, length and whether AA has an agency price for it now), in place of the search box, the Find
// button and the bare <select>. ARIA 1.2 combobox: the input owns a listbox, arrows move the active option, Enter picks
// it, Escape closes. The kit has no combobox yet, so this one lives in the CRM (built from the kit Field / Input / Badge;
// a kit TourPicker is a follow-up). Agencies only ever see the tour title, never a DMC or supplier name.
import { useEffect, useId, useRef, useState } from "react";
import { Badge, Field, HAIRLINE, Input, K, RADIUS, SPACE, TEXT } from "@/app/_kit";
import { simulatedSuffix, useAaSimulatedLabels } from "@/components/useAaSimulatedLabels";
import type { CatalogTour } from "@/lib/aa";
import { bffSend } from "@/lib/bffClient";
import { plural, t, type Lang, type MessageKey } from "@/lib/i18n";

/** UI-only (no business rule): how long the picker waits after the last key before it searches, so typing a word asks
 *  the API once. The page size is the API's own default (GET /aa/catalog ``limit``). */
export const SEARCH_DEBOUNCE_MS = 250;

/** A catalogue tour with AA-1332's flag: true = AA has an agency price now, false = not yet, null = AA not reached. */
export type PickerTour = CatalogTour & { aa_priced?: boolean | null };

/** The BFF path of one search (the term trimmed; empty = the first tours of the assortment). */
export function pickerSearchPath(query: string): string {
  return `aa/catalog?${new URLSearchParams({ q: query.trim(), priced: "true" })}`;
}

/** The option's second line: "VN · 5 days". */
export function tourMeta(tour: PickerTour, lang: Lang): string {
  const parts: string[] = [];
  if (tour.country_code) parts.push(tour.country_code);
  if (tour.duration_days) parts.push(plural(lang, "aa.add.days", tour.duration_days));
  return parts.join(" · ");
}

/** The next active option for a key (wraps at both ends); -1 = none. */
export function moveActive(current: number, key: "ArrowDown" | "ArrowUp", count: number): number {
  if (count === 0) return -1;
  if (key === "ArrowDown") return current < 0 || current >= count - 1 ? 0 : current + 1;
  return current <= 0 ? count - 1 : current - 1;
}

export type KeyAction = "move" | "search" | "open" | "choose" | "close";

/** What a key does in the picker: arrows move the active option (or open the list, searching first when nothing was
 *  asked yet), Enter picks the active option, Escape closes; null = the key is the input's. ``count`` null = no list. */
export function keyAction(key: string, open: boolean, count: number | null, active: number): KeyAction | null {
  if (key === "ArrowDown" || key === "ArrowUp") return arrowAction(open, count);
  const canChoose = open && count !== null && active >= 0 && active < count;
  if (key === "Enter") return canChoose ? "choose" : null;
  if (key === "Escape" && open) return "close";
  return null;
}

function arrowAction(open: boolean, count: number | null): KeyAction {
  if (open) return "move";
  return count === null ? "search" : "open";
}

/** The live status line: searching, or how many tours the list shows. */
export function pickerStatus(busy: boolean, tours: PickerTour[] | null, lang: Lang): string {
  if (busy) return t(lang, "builder.picker.searching");
  return tours ? plural(lang, "builder.picker.results", tours.length) : "";
}

export function TourPicker({
  lang,
  selected,
  disabled = false,
  onPick,
  onError,
}: {
  lang: Lang;
  selected: PickerTour | null;
  disabled?: boolean;
  onPick: (tour: PickerTour) => void;
  /** The API's refusal code of a search (the drawer words it). */
  onError: (detail: string) => void;
}) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const id = useId();
  const listId = `${id}-list`;
  const [query, setQuery] = useState(selected?.title ?? "");
  const [tours, setTours] = useState<PickerTour[] | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0); // the latest search: an older answer that comes back later is dropped
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const simulated = useAaSimulatedLabels(tours?.map((x) => x.source_id)); // AA-1471

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  async function search(term: string) {
    const n = ++asked.current;
    setBusy(true);
    const res = await bffSend<{ tours: PickerTour[] }>("GET", pickerSearchPath(term));
    if (n !== asked.current) return;
    setBusy(false);
    if (!res.ok) {
      setTours(null);
      setOpen(false);
      onError(res.detail);
      return;
    }
    setTours(res.data.tours);
    setActive(res.data.tours.length ? 0 : -1);
    setOpen(true);
  }

  function schedule(term: string) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void search(term), SEARCH_DEBOUNCE_MS);
  }

  function choose(tour: PickerTour) {
    setQuery(tour.title);
    setOpen(false);
    onPick(tour);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const action = keyAction(e.key, open, tours ? tours.length : null, active);
    if (!action) return;
    e.preventDefault();
    if (action === "search") void search(query);
    else if (action === "open") setOpen(true);
    else if (action === "close") setOpen(false);
    else if (action === "choose" && tours) choose(tours[active]);
    else setActive((a) => moveActive(a, e.key as "ArrowDown" | "ArrowUp", tours?.length ?? 0));
  }

  function onFocus() {
    if (!tours) void search(query === selected?.title ? "" : query);
    else setOpen(true);
  }

  return (
    <div style={{ position: "relative", display: "grid", gap: SPACE.xs }} data-testid="builder-aa-picker">
      <Field label={tr("builder.picker.label")} hint={tr("builder.picker.hint")}>
        <Input
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
          autoComplete="off"
          value={query}
          maxLength={80}
          disabled={disabled}
          placeholder={tr("builder.picker.placeholder")}
          onChange={(e) => {
            setQuery(e.target.value);
            schedule(e.target.value);
          }}
          onFocus={onFocus}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          data-testid="builder-aa-search"
        />
      </Field>
      <span role="status" aria-live="polite" style={{ ...TEXT.caption, color: K.muted }} data-testid="builder-aa-picker-status">
        {pickerStatus(busy, tours, lang)}
      </span>
      {open && tours && (
        <ul
          id={listId}
          role="listbox"
          aria-label={tr("builder.picker.label")}
          data-testid="builder-aa-tour"
          style={{
            listStyle: "none",
            margin: 0,
            padding: SPACE.xs,
            display: "grid",
            gap: SPACE["2xs"],
            maxHeight: "min(320px, 50vh)",
            overflowY: "auto",
            border: `${HAIRLINE} solid ${K.line2}`,
            borderRadius: RADIUS.md,
            background: K.card,
          }}
        >
          {tours.length === 0 && (
            <li role="presentation" style={{ ...TEXT.small, color: K.muted, padding: SPACE.sm }}>
              {tr("aa.add.noTours")}
            </li>
          )}
          {tours.map((tour, i) => (
            <TourOption key={tour.source_id} id={`${id}-opt-${i}`} tour={tour} active={i === active} lang={lang}
              suffix={simulatedSuffix(simulated, tour.source_id)} onChoose={() => choose(tour)} onHover={() => setActive(i)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function pricedState(tour: PickerTour): "yes" | "no" | "unknown" {
  if (tour.aa_priced === true) return "yes";
  return tour.aa_priced === false ? "no" : "unknown";
}

/** One tour of the list: its title (and a simulated-price mark), country and length, and the agency price badge. */
function TourOption({
  id,
  tour,
  active,
  lang,
  suffix,
  onChoose,
  onHover,
}: {
  id: string;
  tour: PickerTour;
  active: boolean;
  lang: Lang;
  suffix: string;
  onChoose: () => void;
  onHover: () => void;
}) {
  const priced = pricedState(tour);
  const line = active ? `${HAIRLINE} solid ${K.line2}` : "none";
  return (
    <li
      id={id}
      role="option"
      aria-selected={active}
      data-testid="builder-aa-tour-option"
      data-priced={priced}
      // mousedown, not click: the input's blur would close the list before a click lands
      onMouseDown={(e) => {
        e.preventDefault();
        onChoose();
      }}
      onMouseEnter={onHover}
      style={{
        display: "grid",
        gap: SPACE["2xs"],
        padding: `${SPACE.xs} ${SPACE.sm}`,
        borderRadius: RADIUS.sm,
        cursor: "pointer",
        background: active ? K.bg : "transparent",
        outline: line,
      }}
    >
      <span style={{ ...TEXT.small, color: K.ink, fontWeight: 500, overflowWrap: "anywhere" }}>
        {tour.title}
        {suffix}
      </span>
      <span style={{ display: "flex", gap: SPACE.sm, alignItems: "center", flexWrap: "wrap", ...TEXT.caption, color: K.muted }}>
        {tourMeta(tour, lang)}
        {priced !== "unknown" && (
          <Badge tone={priced === "yes" ? "success" : "warning"}>{t(lang, priced === "yes" ? "builder.picker.priced" : "builder.picker.unpriced")}</Badge>
        )}
      </span>
    </li>
  );
}
