// web/app/(crm)/clients/page.tsx — A-06 Clients (AA-937, card CRM-09; design v3 §2.2, §4.4). The directory shows
// display names only (no e-mail, no phone, no partial digits) and the API writes one list_view audit event per load
// with the ids shown. Search is exact (blind indexes, R35) and never in a URL: the form POSTs the term to
// /clients/search (sealed short-lived cookie, lib/clientSearch.ts) and the page searches with POST
// /crm/v1/travelers/search. Filters and pages are links, so each load is one server read (one audit event). AA-1337: the
// rows are the kit DataTable (cards on a phone, ClientsTable) and New client opens a drawer.
import { cookies } from "next/headers";
import Link from "next/link";
import { EmptyState, ErrorState, K, Button } from "@/app/_kit";
import { BulkTagButton } from "@/components/tags/BulkTagButton";
import { ClientsTable } from "@/components/clients/ClientsTable";
import { NewClientForm } from "@/components/clients/NewClientForm";
import { PageTitle } from "@/components/PageTitle";
import { directoryHref, parseDirectory, SEARCH_MAX, type Directory } from "@/lib/clients";
import { openSearch, searchCookieName } from "@/lib/clientSearch";
import { crmCall } from "@/lib/crmApi";
import { tabContext } from "@/lib/crmContext";
import { fmt, t, type Lang } from "@/lib/i18n";
import type { Role } from "@/lib/nav";
import { serverContext } from "@/lib/serverContext";
import { canBulkTag, tagLabel, type TagVocabulary } from "@/lib/tags";

export const dynamic = "force-dynamic";

const chip = (active: boolean): React.CSSProperties => ({
  fontSize: 12.5,
  padding: "4px 10px",
  borderRadius: 999,
  border: `1px solid ${active ? K.accent : K.line2}`,
  background: active ? K.accentTint : K.card,
  color: active ? K.accentDeep : K.body,
  textDecoration: "none",
});

export default async function ClientsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await tabContext("clients"); // AA-1433: a hidden tab stops here
  if (ctx.apiDown) return null;
  const { session } = await serverContext();
  const f = parseDirectory(await searchParams);
  const q = f.search ? openSearch(ctx.cfg, session, (await cookies()).get(searchCookieName(ctx.cfg))?.value) : "";
  const search = Boolean(q);
  const query = new URLSearchParams();
  if (f.archived) query.set("archived", "true");
  if (f.owner === "me") query.set("owner", "me");
  if (f.page > 1) query.set("page", String(f.page));
  if (f.tag) query.set("tag", f.tag);
  const [res, vocab] = !session
    ? [null, null]
    : await Promise.all([
        search
          ? crmCall<Directory>(ctx.cfg, session, "POST", "travelers/search", { body: { q, archived: f.archived, owner: f.owner, page: f.page, tag: f.tag } })
          : crmCall<Directory>(ctx.cfg, session, "GET", "travelers", { query }),
        // AA-960: the client tags for the filter and bulk tagging.
        crmCall<TagVocabulary>(ctx.cfg, session, "GET", "tags", { query: new URLSearchParams({ applies_to: "client" }) }),
      ]);
  const clientTags = vocab?.ok ? vocab.data.tags.filter((x) => !x.archived) : [];
  const { lang, locale } = ctx;
  const KIND = { email: "clients.byEmail", phone: "clients.byPhone", name: "clients.byName" } as const;
  const matched = res?.ok ? res.data.filter.search : "none";
  const kindLabel = matched !== "none" ? t(lang, KIND[matched]) : null;
  return (
    <div data-testid="crm-clients" style={{ display: "grid", gap: 14, minWidth: 0, maxWidth: 1080 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start", justifyContent: "space-between" }}>
        <PageTitle title={t(lang, "clients.title")} subtitle={t(lang, "clients.subtitle")} />
        <NewClientForm lang={lang} />
      </div>
      <form method="post" action="/clients/search" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <input
          name="q"
          defaultValue={q}
          maxLength={SEARCH_MAX}
          aria-label={t(lang, "clients.search")}
          placeholder={t(lang, "clients.search")}
          style={{ font: "inherit", fontSize: 13.5, padding: "7px 10px", borderRadius: 8, border: `1px solid ${K.line2}`, background: K.card, color: K.ink, flex: "1 1 260px", minWidth: 0 }}
        />
        {f.archived && <input type="hidden" name="archived" value="true" />}
        {f.owner === "me" && <input type="hidden" name="owner" value="me" />}
        <Button type="submit" variant="primary" size="sm">
          {t(lang, "clients.searchButton")}
        </Button>
        {search && (
          <a href={directoryHref({ archived: f.archived, owner: f.owner })} style={chip(false)}>
            {t(lang, "clients.clear")}
          </a>
        )}
      </form>
      <nav style={{ display: "flex", flexWrap: "wrap", gap: 8 }} aria-label={t(lang, "clients.title")}>
        <a href={directoryHref({ search, owner: f.owner, tag: f.tag })} style={chip(!f.archived)}>
          {t(lang, "clients.active")}
        </a>
        <a href={directoryHref({ search, owner: f.owner, archived: true, tag: f.tag })} style={chip(f.archived)}>
          {t(lang, "clients.archived")}
        </a>
        <a href={directoryHref({ search, archived: f.archived, tag: f.tag })} style={chip(f.owner === "anyone")}>
          {t(lang, "clients.everyone")}
        </a>
        <a href={directoryHref({ search, archived: f.archived, owner: "me", tag: f.tag })} style={chip(f.owner === "me")}>
          {t(lang, "clients.mine")}
        </a>
        <Link href="/clients/duplicates" style={chip(false)} data-testid="clients-duplicates-link">
          {t(lang, "onb.dup.title")}
        </Link>
      </nav>
      {clientTags.length > 0 && <TagFilter f={f} search={search} tags={clientTags} role={ctx.role} lang={lang} />}
      {!res || !res.ok ? (
        <ErrorState message={t(lang, res?.status === 422 ? "clients.noResults" : "clients.error")} />
      ) : res.data.items.length === 0 ? (
        <NoClients search={search} filtered={f.archived || f.owner === "me" || f.tag !== null || f.page > 1} lang={lang} />
      ) : (
        <>
          {kindLabel && <p style={{ margin: 0, fontSize: 12.5, color: K.muted }}>{fmt(t(lang, "clients.searchedBy"), { kind: kindLabel })}</p>}
          <ClientsTable clients={res.data.items} whole={f.page === 1 && !res.data.has_more} lang={lang} locale={locale} />
          <Pages f={f} search={search} more={res.data.has_more} lang={lang} />
        </>
      )}
    </div>
  );
}

/** Nothing to list: an exact search with no match, filters that leave nothing (with the way back), or no client yet. */
function NoClients({ search, filtered, lang }: { search: boolean; filtered: boolean; lang: Lang }) {
  if (search) return <EmptyState title={t(lang, "clients.noResults")} />;
  if (!filtered) return <EmptyState title={t(lang, "section.clients.title")} description={t(lang, "section.clients.body")} />;
  return (
    <EmptyState
      title={t(lang, "clients.noMatch")}
      action={
        <a href={directoryHref({})} style={chip(false)}>
          {t(lang, "clients.showAll")}
        </a>
      }
    />
  );
}

/** Previous / Next: links, one list read each. */
function Pages({ f, search, more, lang }: { f: ReturnType<typeof parseDirectory>; search: boolean; more: boolean; lang: Lang }) {
  return (
    <nav style={{ display: "flex", gap: 10 }}>
      {f.page > 1 && (
        <a href={directoryHref({ ...f, search, page: f.page - 1 })} style={chip(false)}>
          {t(lang, "clients.prev")}
        </a>
      )}
      {more && (
        <a href={directoryHref({ ...f, search, page: f.page + 1 })} style={chip(false)}>
          {t(lang, "clients.next")}
        </a>
      )}
    </nav>
  );
}

/** AA-960: the client tags as filter links, and (owner, agent) tagging every client the filters leave. */
function TagFilter({ f, search, tags, role, lang }: { f: ReturnType<typeof parseDirectory>; search: boolean; tags: TagVocabulary["tags"]; role: Role; lang: Lang }) {
  return (
    <nav data-testid="clients-tag-filter" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }} aria-label={t(lang, "tag.filter")}>
      <span style={{ fontSize: 12.5, color: K.muted }}>{t(lang, "tag.filter")}:</span>
      <a href={directoryHref({ search, archived: f.archived, owner: f.owner })} style={chip(!f.tag)}>
        {t(lang, "tag.filterAll")}
      </a>
      {tags.map((x) => (
        <a key={x.tag_id} href={directoryHref({ search, archived: f.archived, owner: f.owner, tag: x.code })} style={chip(f.tag === x.code)} data-code={x.code}>
          {tagLabel(lang, x)}
        </a>
      ))}
      {canBulkTag(role) && (
        <BulkTagButton
          subject="client"
          lang={lang}
          selection={{ filter: { archived: f.archived, ...(f.owner === "me" ? { owner: "me" } : {}), ...(f.tag ? { tag: f.tag } : {}) } }}
          scope={[t(lang, f.archived ? "clients.archived" : "clients.active"), f.owner === "me" ? t(lang, "clients.mine") : null, f.tag ? tagLabel(lang, tags.find((x) => x.code === f.tag) ?? { code: f.tag, name: f.tag, kind: "agency" }) : null].filter(Boolean).join(" · ")}
        />
      )}
    </nav>
  );
}
