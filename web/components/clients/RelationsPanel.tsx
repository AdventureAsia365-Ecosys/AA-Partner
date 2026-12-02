"use client";
// web/components/clients/RelationsPanel.tsx — the Relationships panel of the client profile A-07 (AA-937; the API writes
// the inverse, R7). AA-1222: the search posts its term to travelers/search (the API refuses GET /travelers?q= with
// 422: a name, e-mail or phone stays out of URLs), and every outcome shows here, next to the box: the picker,
// "No client matches", a search error, or why "Add" was refused.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, K } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { bffSend } from "@/lib/bffClient";
import {
  RELATION_KINDS,
  SEARCH_MAX,
  relationAddError,
  relationLabel,
  searchRelationCandidates,
  type ClientProfile,
  type RelationCandidate,
  type RelationKind,
  type RelationSearch,
} from "@/lib/clients";
import { type Lang, type MessageKey, plural, t } from "@/lib/i18n";

const field: React.CSSProperties = {
  font: "inherit",
  fontSize: 13,
  padding: "6px 8px",
  borderRadius: 8,
  border: `1px solid ${K.line2}`,
  background: K.card,
  color: K.ink,
  maxWidth: "100%",
  minWidth: 0,
};
const note: React.CSSProperties = { margin: 0, fontSize: 13 };

type Relation = ClientProfile["relations"][number];

export function RelationsPanel({ travelerId, relations, lang }: { travelerId: string; relations: Relation[]; lang: Lang }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  async function remove(relationId: string) {
    setBusy(true);
    setError(null);
    const res = await bffSend("DELETE", `travelers/${travelerId}/relations/${relationId}`);
    setBusy(false);
    if (res.ok) router.refresh();
    else if (!res.redirecting) setError("clients.error.save");
  }

  return (
    <Panel title={t(lang, "clients.relations")} testId="client-relations">
      <RelationList relations={relations} lang={lang} busy={busy} onRemove={(rid) => void remove(rid)} />
      {error && (
        <p role="alert" style={{ ...note, margin: "0 0 10px", color: K.danger }}>
          {t(lang, error)}
        </p>
      )}
      <RelationAdd travelerId={travelerId} lang={lang} onAdded={() => router.refresh()} />
    </Panel>
  );
}

function RelationList({ relations, lang, busy, onRemove }: { relations: Relation[]; lang: Lang; busy: boolean; onRemove: (relationId: string) => void }) {
  if (relations.length === 0) return <p style={{ margin: "0 0 10px", fontSize: 13, color: K.muted }}>{t(lang, "clients.noRelations")}</p>;
  return (
    <ul style={{ listStyle: "none", margin: "0 0 12px", padding: 0, display: "grid", gap: 8 }}>
      {relations.map((r) => (
        <li key={r.relation_id} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between", fontSize: 13.5 }}>
          <span style={{ minWidth: 0 }}>
            <a href={`/clients/${r.traveler_id}`} style={{ color: K.ink, overflowWrap: "anywhere" }}>
              {r.display_name}
            </a>{" "}
            <span style={{ color: K.muted }}>
              · {relationLabel(lang, r.kind)}
              {r.trips_together ? ` · ${plural(lang, "clients.together", r.trips_together)}` : ""}
            </span>
          </span>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRemove(r.relation_id)}>
            {t(lang, "clients.remove")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function RelationAdd({ travelerId, lang, onAdded }: { travelerId: string; lang: Lang; onAdded: () => void }) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<RelationSearch>({ state: "idle" });
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [pick, setPick] = useState("");
  const [kind, setKind] = useState<RelationKind>("spouse");

  async function find() {
    setSearching(true);
    setError(null);
    const found = await searchRelationCandidates((method, path, body) => bffSend(method, path, body), query, travelerId);
    setSearching(false);
    setSearch(found);
    setPick(onlyMatch(found));
  }

  async function add() {
    setAdding(true);
    setError(null);
    const res = await bffSend("POST", `travelers/${travelerId}/relations`, { to_traveler_id: pick, kind });
    setAdding(false);
    if (!res.ok) {
      if (!res.redirecting) setError(relationAddError(res.status));
      return;
    }
    setSearch({ state: "idle" });
    setPick("");
    setQuery("");
    onAdded();
  }

  return (
    <form
      data-testid="client-relation-search"
      style={{ display: "grid", gap: 6 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (query.trim() && !searching) void find();
      }}
    >
      <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <input
          aria-label={t(lang, "clients.relationSearch")}
          placeholder={t(lang, "clients.relationSearch")}
          data-testid="client-relation-query"
          value={query}
          maxLength={SEARCH_MAX}
          onChange={(e) => {
            setQuery(e.target.value);
            if (search.state !== "found") setSearch({ state: "idle" });
          }}
          style={{ ...field, flex: "1 1 200px" }}
        />
        <Button size="sm" variant="ghost" type="submit" disabled={!query.trim() || searching} testId="client-relation-find">
          {t(lang, "clients.searchButton")}
        </Button>
      </span>
      <SearchOutcome search={search} lang={lang} />
      {search.state === "found" && (
        <PickRow
          items={search.items}
          lang={lang}
          pick={pick}
          kind={kind}
          busy={adding}
          onPick={setPick}
          onKind={setKind}
          onAdd={() => void add()}
        />
      )}
      {error && (
        <p role="alert" data-testid="client-relation-error" style={{ ...note, color: K.danger }}>
          {t(lang, error)}
        </p>
      )}
    </form>
  );
}

/** A single match is picked for the member; several leave the choice open. */
function onlyMatch(found: RelationSearch): string {
  return found.state === "found" && found.items.length === 1 ? found.items[0].traveler_id : "";
}

function SearchOutcome({ search, lang }: { search: RelationSearch; lang: Lang }) {
  if (search.state === "none") {
    return (
      <p role="status" data-testid="client-relation-none" style={{ ...note, color: K.muted }}>
        {t(lang, "clients.noResults")}
      </p>
    );
  }
  if (search.state === "error") {
    return (
      <p role="alert" style={{ ...note, color: K.danger }}>
        {t(lang, search.message)}
      </p>
    );
  }
  return null;
}

function PickRow(props: {
  items: RelationCandidate[];
  lang: Lang;
  pick: string;
  kind: RelationKind;
  busy: boolean;
  onPick: (id: string) => void;
  onKind: (kind: RelationKind) => void;
  onAdd: () => void;
}) {
  const { items, lang, pick, kind, busy } = props;
  return (
    <span style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
      <select data-testid="client-relation-pick" aria-label={t(lang, "clients.relationPick")} value={pick} onChange={(e) => props.onPick(e.target.value)} style={field}>
        <option value="">—</option>
        {items.map((c) => (
          <option key={c.traveler_id} value={c.traveler_id}>
            {c.display_name}
          </option>
        ))}
      </select>
      <select data-testid="client-relation-kind" aria-label={t(lang, "clients.relationKind")} value={kind} onChange={(e) => props.onKind(e.target.value as RelationKind)} style={field}>
        {RELATION_KINDS.map((k) => (
          <option key={k} value={k}>
            {relationLabel(lang, k)}
          </option>
        ))}
      </select>
      <Button size="sm" variant="secondary" type="button" testId="client-relation-add" disabled={!pick || busy} onClick={props.onAdd}>
        {t(lang, "clients.addRelation")}
      </Button>
    </span>
  );
}
