"use client";
// web/components/pipeline/NewTripDrawer.tsx — "New trip" (AA-1262, S300 audit journey T4 "a client phoned"): a button
// that opens the kit Drawer with the inquiry fields an agent knows after a call, then POST trips (BFF allow-list,
// API app/intake/member_trip.py). Two clicks for the commonest case: open, type the caller's name (and phone), Create.
// The client is new (name, optional phone and e-mail) or found by search; started from a client profile, the drawer is
// for that client. A new client whose e-mail or phone is already on file answers 409 duplicate_traveler with that
// client's id: the drawer offers "Use that client" instead of creating a twin. How the client reached the agency is
// the agency's own list (GET trip-sources: the admin-editable setting crm.intake.member_trip_sources), read when the
// drawer opens; none picked (or the list not loaded) lets the API take the first. The contact consent the member
// records starts unticked and saving without it is refused. On success the trip opens, or `onCreated` has the ids: the
// Inbox links the conversation it started from (AA-1333) and stays there.
// AA-1293: NewTripPanel is the drawer alone, on the page while it is open; the command palette opens it from any page
// (components/search/CrmPalette.tsx), NewTripDrawer is the button with it.
// Kit components only (ADR 0016): Drawer, Field, Input, Select, Textarea, Checkbox, SegmentedControl, Button.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Drawer, Field, Input, K, SegmentedControl, Select, Textarea, useToast } from "@/app/_kit";
import { useUnsavedClose } from "@/app/_kit/core/useUnsavedClose";
import { bffSend } from "@/lib/bffClient";
import { searchRelationCandidates, SEARCH_MAX, type RelationSearch } from "@/lib/clients";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import {
  MAX_ADULTS,
  MAX_NAME,
  MAX_NIGHTS,
  MAX_NOTE,
  TRIP_BUDGETS,
  TRIP_DESTINATIONS,
  duplicateClientId,
  emptyNewTrip,
  newTripChanged,
  newTripBody,
  newTripErrorKey,
  newTripProblem,
  startSource,
  tripSourceLabel,
  tripSourceOptions,
  type ClientChoice,
  type NewTripPrefill,
  type NewTripState,
  type TripSourceOption,
} from "@/lib/newTrip";

const note: React.CSSProperties = { margin: 0, fontSize: 13, color: K.muted, overflowWrap: "anywhere" };

interface NewTripProps {
  lang: Lang;
  /** Started from a client profile: the trip is for this client (no client choice in the drawer). */
  client?: { travelerId: string; name: string };
  /** What is known of the new client already. */
  prefill?: NewTripPrefill;
  /** Given, it gets the new trip and its client, and the page stays. */
  onCreated?: (made: { trip_id: string; traveler_id: string }) => void;
}

export function NewTripDrawer({
  size = "md",
  variant = "primary",
  label,
  ...trip
}: NewTripProps & {
  size?: "sm" | "md";
  variant?: "primary" | "secondary";
  /** The button's words, when not "New trip". */
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span data-testid="new-trip-open">
        <Button size={size} variant={variant} onClick={() => setOpen(true)}>
          <OpenLabel lang={trip.lang} label={label} />
        </Button>
      </span>
      {open && <NewTripPanel {...trip} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The drawer, open for as long as it is on the page; every opening starts from an empty form. */
export function NewTripPanel({ lang, client, prefill, onCreated, onClose }: NewTripProps & { onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const tr = (key: MessageKey) => t(lang, key);
  const nameRef = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<NewTripState>(() => emptyNewTrip(client, prefill));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<RelationSearch>({ state: "idle" });
  const [searching, setSearching] = useState(false);
  const [sources, setSources] = useState<TripSourceOption[]>([]);

  const set = (patch: Partial<NewTripState>) => setState((s) => ({ ...s, ...patch }));
  const problem = newTripProblem(state);
  const fixedClient = client !== undefined;
  const { ifClean, unsavedDialog } = useUnsavedClose(newTripChanged(state, sources, client, prefill), { saving: busy }); // AA-1238
  const close = () => ifClean(onClose);

  const [opened] = useState(prefill); // the prefill it opened with: a new object on a later render reads nothing again
  useEffect(() => {
    let live = true;
    void bffSend<unknown>("GET", "trip-sources").then((res) => {
      if (!live || !res.ok) return; // not loaded: the choice stays hidden; the API takes the agency's first source
      const options = tripSourceOptions(res.data);
      setSources(options);
      setState((s) => (s.source || !options.length ? s : { ...s, source: startSource(options, opened) }));
    });
    return () => {
      live = false;
    };
  }, [opened]);

  async function find() {
    setSearching(true);
    const found = await searchRelationCandidates((method, path, body) => bffSend(method, path, body), query, "");
    setSearching(false);
    setSearch(found);
    if (found.state === "found" && found.items.length === 1) {
      set({ client: { kind: "existing", travelerId: found.items[0].traveler_id, name: found.items[0].display_name } });
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    setDuplicate(null);
    const res = await bffSend<{ trip_id: string; traveler_id: string; title: string }>("POST", "trips", newTripBody(state));
    setBusy(false);
    if (res.ok) {
      onClose();
      toast.success(fmt(tr("newTrip.created"), { title: res.data.title }));
      if (onCreated) onCreated({ trip_id: res.data.trip_id, traveler_id: res.data.traveler_id });
      else router.push(`/pipeline/${res.data.trip_id}`);
      return;
    }
    if (res.redirecting) return;
    setError(newTripErrorKey(res.status, res.detail));
    if (res.detail === "duplicate_traveler") setDuplicate(duplicateClientId(res.body));
  }

  function pickDuplicate() {
    if (!duplicate || state.client.kind !== "new") return;
    set({ client: { kind: "existing", travelerId: duplicate, name: state.client.name } });
    setDuplicate(null);
    setError(null);
  }

  const c = state.client;
  return (
    <>
      <Drawer
        open
        onClose={close}
        title={tr("newTrip.title")}
        width={520}
        testId="new-trip-drawer"
        initialFocusRef={fixedClient ? undefined : nameRef}
        footer={
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Button type="submit" form="new-trip-form" variant="primary" disabled={busy} testId="new-trip-save">
              {busy ? tr("newTrip.saving") : tr("newTrip.save")}
            </Button>
            <Button variant="ghost" onClick={close}>
              {tr("newTrip.cancel")}
            </Button>
          </div>
        }
      >
        <form id="new-trip-form" data-testid="new-trip-form" onSubmit={save} style={{ display: "grid", gap: 14, minWidth: 0 }}>
          <p style={note}>{tr("newTrip.lead")}</p>

          {fixedClient ? (
            <p data-testid="new-trip-client" style={{ ...note, color: K.ink, fontWeight: 500 }}>
              {fmt(tr("newTrip.client.chosen"), { name: client.name })}
            </p>
          ) : (
            <ClientPicker
              lang={lang}
              prefill={prefill}
              client={c}
              nameRef={nameRef}
              onClient={(next) => {
                setDuplicate(null);
                setError(null);
                set({ client: next });
              }}
              search={
                <ClientSearch
                  lang={lang}
                  query={query}
                  search={search}
                  searching={searching}
                  onQuery={(q) => {
                    setQuery(q);
                    setSearch({ state: "idle" });
                  }}
                  onFind={() => void find()}
                  onPick={(id, name) => set({ client: { kind: "existing", travelerId: id, name } })}
                />
              }
            />
          )}

          {sources.length > 0 && (
            <SegmentedControl<string>
              label={tr("newTrip.source")}
              value={state.source}
              onChange={(source) => set({ source })}
              appearance="chips"
              size="sm"
              options={sources.map((s) => ({ value: s.code, label: tripSourceLabel(lang, s) }))}
              testId="new-trip-source"
            />
          )}

          <Field as="div" label={tr("newTrip.destinations")} hint={tr("newTrip.destinationsHint")}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px" }}>
              {TRIP_DESTINATIONS.map((d) => (
                <Checkbox
                  key={d}
                  label={tr(`dest.${d}` as MessageKey)}
                  checked={state.destinations.includes(d)}
                  onChange={(e) =>
                    set({ destinations: e.target.checked ? [...state.destinations, d] : state.destinations.filter((x) => x !== d) })
                  }
                />
              ))}
            </div>
          </Field>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 12, minWidth: 0 }}>
            <Field label={tr("newTrip.month")}>
              <Input type="month" value={state.month} onChange={(e) => set({ month: e.target.value })} />
            </Field>
            <Field label={tr("newTrip.nights")}>
              <Input type="number" inputMode="numeric" min={1} max={MAX_NIGHTS} value={state.nights} onChange={(e) => set({ nights: e.target.value })} />
            </Field>
            <Field label={tr("newTrip.adults")} required>
              <Input type="number" inputMode="numeric" min={1} max={MAX_ADULTS} value={state.adults} onChange={(e) => set({ adults: e.target.value })} />
            </Field>
          </div>

          <Field label={tr("newTrip.budget")}>
            <Select
              value={state.budget}
              onChange={(e) => set({ budget: e.target.value })}
              options={[
                { value: "", label: tr("newTrip.budget.none") },
                ...TRIP_BUDGETS.map((b) => ({ value: b, label: tr(`budget.${b}` as MessageKey) })),
              ]}
            />
          </Field>

          <Field label={tr("newTrip.note")} hint={tr("newTrip.noteHint")}>
            <Textarea rows={4} maxLength={MAX_NOTE} value={state.note} onChange={(e) => set({ note: e.target.value })} />
          </Field>

          <div style={{ display: "grid", gap: 4, minWidth: 0 }}>
            <Checkbox label={tr("newTrip.consent")} checked={state.consent} onChange={(e) => set({ consent: e.target.checked })} data-testid="new-trip-consent" />
            <p style={{ ...note, fontSize: 12.5, paddingLeft: 24 }}>{tr("newTrip.consentHint")}</p>
          </div>

          {error && (
            <p role="alert" data-testid="new-trip-error" style={{ ...note, color: K.danger }}>
              {tr(error)}{" "}
              {duplicate && state.client.kind === "new" && (
                <Button size="sm" variant="secondary" onClick={pickDuplicate} testId="new-trip-use-existing">
                  {tr("newTrip.error.useExisting")}
                </Button>
              )}
            </p>
          )}
        </form>
      </Drawer>
      {unsavedDialog}
    </>
  );
}

function OpenLabel({ lang, label }: { lang: Lang; label?: string }) {
  return <>+ {label ?? t(lang, "newTrip.open")}</>;
}

/** The client of the trip: a new one by name (phone and e-mail optional), or one found by search. */
function ClientPicker({
  lang,
  client: c,
  nameRef,
  onClient,
  search,
  prefill,
}: {
  lang: Lang;
  client: ClientChoice;
  nameRef: React.RefObject<HTMLInputElement | null>;
  onClient: (next: ClientChoice) => void;
  /** The search box, shown while no existing client is chosen. */
  search: React.ReactNode;
  /** What a new client starts on: coming back from "existing" keeps the address of the conversation. */
  prefill?: NewTripPrefill;
}) {
  const tr = (key: MessageKey) => t(lang, key);
  return (
    <section style={{ display: "grid", gap: 10, minWidth: 0 }}>
      <SegmentedControl<"new" | "existing">
        label={tr("newTrip.client")}
        value={c.kind}
        onChange={(kind) => onClient(kind === "new" ? emptyNewTrip(undefined, prefill).client : { kind: "existing", travelerId: "", name: "" })}
        options={[
          { value: "new", label: tr("newTrip.client.new") },
          { value: "existing", label: tr("newTrip.client.existing") },
        ]}
        testId="new-trip-client-kind"
      />
      {c.kind === "new" ? (
        <>
          <Field label={tr("newTrip.client.name")} required>
            <Input ref={nameRef} maxLength={MAX_NAME} value={c.name} autoComplete="off" data-testid="new-trip-name"
              onChange={(e) => onClient({ ...c, name: e.target.value })} />
          </Field>
          <Field label={tr("newTrip.client.phone")} hint={tr("newTrip.client.phoneHint")}>
            <Input type="tel" maxLength={40} value={c.phone} autoComplete="off" data-testid="new-trip-phone"
              onChange={(e) => onClient({ ...c, phone: e.target.value })} />
          </Field>
          <Field label={tr("newTrip.client.email")} hint={tr("newTrip.client.emailHint")}>
            <Input type="email" maxLength={254} value={c.email} autoComplete="off" data-testid="new-trip-email"
              onChange={(e) => onClient({ ...c, email: e.target.value })} />
          </Field>
        </>
      ) : c.travelerId ? (
        <p data-testid="new-trip-client" style={{ ...note, color: K.ink, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontWeight: 500 }}>{fmt(tr("newTrip.client.chosen"), { name: c.name })}</span>
          <Button size="sm" variant="ghost" onClick={() => onClient({ kind: "existing", travelerId: "", name: "" })}>
            {tr("newTrip.client.change")}
          </Button>
        </p>
      ) : (
        search
      )}
    </section>
  );
}

function ClientSearch({
  lang,
  query,
  search,
  searching,
  onQuery,
  onFind,
  onPick,
}: {
  lang: Lang;
  query: string;
  search: RelationSearch;
  searching: boolean;
  onQuery: (q: string) => void;
  onFind: () => void;
  onPick: (id: string, name: string) => void;
}) {
  const tr = (key: MessageKey) => t(lang, key);
  return (
    <div style={{ display: "grid", gap: 8, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
        <Field label={tr("newTrip.client.search")} style={{ flex: "1 1 220px" }}>
          <Input
            value={query}
            maxLength={SEARCH_MAX}
            data-testid="new-trip-search"
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              // Enter finds the client; it never submits the trip form.
              if (e.key === "Enter") {
                e.preventDefault();
                if (query.trim() && !searching) onFind();
              }
            }}
          />
        </Field>
        <Button variant="secondary" disabled={!query.trim() || searching} onClick={onFind} testId="new-trip-find">
          {tr("newTrip.client.find")}
        </Button>
      </div>
      {search.state === "none" && <p style={note}>{tr("newTrip.client.none")}</p>}
      {search.state === "error" && (
        <p role="alert" style={{ ...note, color: K.danger }}>
          {tr(search.message)}
        </p>
      )}
      {search.state === "found" && (
        <Field label={tr("newTrip.client.pick")}>
          <Select
            value=""
            onChange={(e) => {
              const item = search.items.find((i) => i.traveler_id === e.target.value);
              if (item) onPick(item.traveler_id, item.display_name);
            }}
            options={[{ value: "", label: tr("newTrip.client.pick") }, ...search.items.map((i) => ({ value: i.traveler_id, label: i.display_name }))]}
          />
        </Field>
      )}
    </div>
  );
}
