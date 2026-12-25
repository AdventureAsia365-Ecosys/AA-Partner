"use client";
// web/components/tags/TagsSettings.tsx — Settings > Tags (card CRM-29b, AA-960; design v3 R3, R29): the agency's trip
// and client tags with how many records carry each, and the app's system tags (read only, worded by code). The owner
// renames, recolours, archives / restores and deletes a tag (the delete dialog says how many records lose it); every
// other role reads. Changes go straight to the API (PATCH / DELETE /tags/{id}) and the list reloads. AA-1335: a row
// reads until its Edit is pressed and one tag is edited at a time, so there is one Save on the page (not one a row).
import { useState } from "react";
import { Badge, Button, ConfirmModal, Input, K, Select, SPACE, Switch, useHydrated } from "@/app/_kit";
import { Panel } from "@/components/PageTitle";
import { useUnsaved } from "@/components/settings/UnsavedGuard";
import { bffSend } from "@/lib/bffClient";
import { fmt, t, type Lang, type MessageKey } from "@/lib/i18n";
import { TONES, tagErrorKey, tagLabel, type Subject, type Tag, type TagTone, type TagVocabulary } from "@/lib/tags";

type Done = (msg: string | null, error?: boolean) => void;
interface Editing {
  /** This row's editor is open. */
  open: boolean;
  /** Another row's editor is open: one at a time. */
  blocked: boolean;
  set: (open: boolean) => void;
}

async function patchTag(tag: Tag, body: Record<string, unknown>, lang: Lang, onDone: Done): Promise<boolean> {
  const res = await bffSend<Tag>("PATCH", `tags/${tag.tag_id}`, body);
  if (res.ok) onDone(t(lang, "tag.settings.saved"));
  else if (!res.redirecting) onDone(t(lang, tagErrorKey(res.detail) as MessageKey), true);
  return res.ok;
}

function TagEditor({ tag, lang, onDone, onClose }: { tag: Tag; lang: Lang; onDone: Done; onClose: () => void }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const [name, setName] = useState(tag.name);
  const [tone, setTone] = useState<TagTone>(tag.tone);
  const { dirty } = useUnsaved({ name: name.trim(), tone });
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const saved = await patchTag(tag, { name, tone }, lang, onDone);
    setBusy(false);
    if (saved) onClose();
  }

  return (
    <form
      data-testid="tag-editor"
      style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center", flex: "1 1 320px" }}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <span style={{ flex: "1 1 160px", minWidth: 0 }}>
        <Input size="sm" aria-label={tr("tag.settings.name")} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </span>
      <span style={{ width: 130 }}>
        <Select size="sm" aria-label={tr("tag.settings.tone")} value={tone} onChange={(e) => setTone(e.target.value as TagTone)}
          options={TONES.map((x) => ({ value: x, label: tr(`tag.tone.${x}`) }))} />
      </span>
      <Button type="submit" size="sm" variant="primary" disabled={!dirty || busy}>
        {tr("tag.settings.save")}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
        {tr("tag.settings.cancel")}
      </Button>
    </form>
  );
}

/** What the owner does to a tag that is not being edited: open its editor, archive or restore it, delete it. */
function TagActions({ tag, lang, blocked, onEdit, onDone }: { tag: Tag; lang: Lang; blocked: boolean; onEdit: () => void; onDone: Done }) {
  const hydrated = useHydrated();
  const tr = (key: string) => t(lang, key as MessageKey);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);

  async function archive() {
    setBusy(true);
    await patchTag(tag, { archived: !tag.archived }, lang, onDone);
    setBusy(false);
  }

  async function remove() {
    setBusy(true);
    const res = await bffSend("DELETE", `tags/${tag.tag_id}`);
    setBusy(false);
    setConfirm(false);
    if (!res.ok) return res.redirecting ? undefined : onDone(tr(tagErrorKey(res.detail)), true);
    onDone(null);
  }

  return (
    <span style={{ display: "flex", flexWrap: "wrap", gap: SPACE.sm, alignItems: "center" }}>
      <Button size="sm" variant="secondary" disabled={blocked || busy || !hydrated} onClick={onEdit}>
        {tr("tag.settings.edit")}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy || !hydrated} onClick={() => void archive()}>
        {tr(tag.archived ? "tag.settings.restore" : "tag.settings.archive")}
      </Button>
      <Button size="sm" variant="danger" disabled={busy || !hydrated} onClick={() => setConfirm(true)}>
        {tr("tag.settings.delete")}
      </Button>
      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => void remove()}
        title={fmt(tr("tag.settings.deleteTitle"), { tag: tag.name })}
        body={fmt(tr("tag.settings.deleteBody"), { n: tag.uses ?? 0 })}
        confirmLabel={tr("tag.settings.delete")}
        cancelLabel={tr("tag.bulk.cancel")}
        destructive
        busy={busy}
        testId="tag-delete-dialog"
      />
    </span>
  );
}

function TagRow({ tag, canManage, lang, editing, onDone }: { tag: Tag; canManage: boolean; lang: Lang; editing?: Editing; onDone: Done }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  return (
    <li data-testid="tag-row" data-code={tag.code} data-archived={tag.archived ? "" : undefined} style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "6px 0", borderTop: `1px solid ${K.line}` }}>
      <span style={{ minWidth: 140 }}>
        <Badge tone={tag.tone} dot={false}>
          {tagLabel(lang, tag)}
        </Badge>
      </span>
      <span style={{ fontSize: 12.5, color: K.muted, minWidth: 90 }}>{fmt(tr("tag.settings.uses"), { n: tag.uses ?? 0 })}</span>
      {tag.archived && <Badge tone="neutral">{tr("tag.settings.archived")}</Badge>}
      {canManage && editing?.open && <TagEditor tag={tag} lang={lang} onDone={onDone} onClose={() => editing.set(false)} />}
      {canManage && editing && !editing.open && <TagActions tag={tag} lang={lang} blocked={editing.blocked} onEdit={() => editing.set(true)} onDone={onDone} />}
    </li>
  );
}

export function TagsSettings({ initial, lang }: { initial: TagVocabulary; lang: Lang }) {
  const tr = (key: string) => t(lang, key as MessageKey);
  const [view, setView] = useState(initial);
  const [archived, setArchived] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  async function reload(showArchived = archived) {
    const res = await bffSend<TagVocabulary>("GET", `tags${showArchived ? "?archived=true" : ""}`);
    if (res.ok) setView(res.data);
  }

  function done(msg: string | null, error = false) {
    setNotice(msg ? { text: msg, error } : null);
    void reload();
  }

  const section = (subject: Subject, title: string) => {
    const agency = view.tags.filter((x) => x.applies_to === subject && x.kind === "agency");
    const system = view.tags.filter((x) => x.applies_to === subject && x.kind === "system");
    return (
      <Panel title={title} testId={`tags-${subject}`}>
        {agency.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: K.muted }}>{tr("tag.settings.empty")}</p>
        ) : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {agency.map((x) => (
              <TagRow key={`${x.tag_id}:${x.name}:${x.tone}:${x.archived}`} tag={x} canManage={view.can_manage} lang={lang} onDone={done}
                editing={{ open: editId === x.tag_id, blocked: view.tags.some((v) => v.tag_id === editId), set: (open) => setEditId(open ? x.tag_id : null) }} />
            ))}
          </ul>
        )}
        {system.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <p style={{ margin: "0 0 4px", fontSize: 12.5, color: K.muted }} title={tr("tag.systemHint")}>
              {tr("tag.settings.systemTags")}
            </p>
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {system.map((x) => (
                <TagRow key={x.tag_id} tag={x} canManage={false} lang={lang} onDone={done} />
              ))}
            </ul>
          </div>
        )}
      </Panel>
    );
  };

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Switch
          checked={archived}
          label={tr("tag.settings.showArchived")}
          onChange={(on) => {
            setArchived(on);
            void reload(on);
          }}
        />
        <span style={{ fontSize: 13 }}>{tr("tag.settings.showArchived")}</span>
      </div>
      {notice && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: notice.error ? K.danger : K.success }}>
          {notice.text}
        </p>
      )}
      {section("trip", tr("tag.settings.trips"))}
      {section("client", tr("tag.settings.clients"))}
    </div>
  );
}
