"use client";
// web/app/(studio)/portal/_components/ReviewDrawer.tsx
// AA-669 — the My Content detail view, shown in the kit Drawer when a row is opened. Carries over
// the copy-lock, flag banner, inline edit and export actions from the old ReviewList card
// (AA-501/AA-519/AA-614) unchanged in behaviour.
// AA-1088 (M6, S278 audit) — the drawer shows only the agency's own text and the AI notice. The old
// "Where this came from" block showed the writer's brief (the angle's formula and style, the source
// fact) and the search context it used (people-also-ask, related terms): internal input of the
// writer, not the agency's content (tenant-sees-content-only rule). tests/studio/reviewDrawer.test.ts
// keeps it out.
// AA-1240: Edit is an owner / editor action (a kit WriteOnly under My Content's StudioRoleGate); a viewer reads and exports.

import { Download, Loader2, Pencil, Save, X } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";
import { type ContentItem } from "./reviewListApi";
import { AiNotice, Button, K, TYPE, WriteOnly, sans, useT, type Translator } from "@/app/_kit";
import { REVIEW_DRAWER_MESSAGES } from "./publish.messages";
import { MarkdownBody } from "./markdownText";

/** What stands in for the text of a piece that has none to show (null = show the text). */
function noTextNote(item: ContentItem, t: Translator<typeof REVIEW_DRAWER_MESSAGES.en>): ReactNode {
  const box: CSSProperties = { padding: "14px 16px", borderRadius: 10, border: `1px solid ${K.line}`, background: K.bg, fontSize: 13, color: K.muted, lineHeight: 1.5 };
  if (item.other_post) return <div style={box}>{t("otherPost")}</div>;
  if (item.ready_state === "in_progress") {
    return (
      <div style={{ ...box, display: "flex", alignItems: "center", gap: 8 }}>
        <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> {t("stillWriting")}
      </div>
    );
  }
  if (item.ready_state === "not_ready" && !item.content_text) return <div style={box}>{t("didntFinish")}</div>;
  return null;
}

/** Publish sends the saved text, never the open draft, so it waits until the edit is saved or cancelled. */
function PublishLine({ editing, children }: { editing: boolean; children?: ReactNode }) {
  const t = useT(REVIEW_DRAWER_MESSAGES);
  if (!editing || !children) return children;
  return <span data-testid="publish-after-edit" style={{ fontSize: TYPE.small, color: K.muted }}>{t("finishEditFirst")}</span>;
}

export function ReviewDrawer({
  item,
  onSave,
  onExport,
  saving,
  onCopyAttempt,
  publishState,
}: {
  item: ContentItem;
  onSave: (pieceId: string, text: string) => Promise<void>;
  onExport: (item: ContentItem, format: "text" | "html", mode?: "document" | "fragment") => void;
  saving: boolean;
  onCopyAttempt: () => void;
  /** AA-1338: the piece's publish state and action (PublishState), above its text; not offered while an edit is open. */
  publishState?: ReactNode;
}) {
  const t = useT(REVIEW_DRAWER_MESSAGES);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.content_text ?? "");
  const editable = item.content_text !== null;

  const note = noTextNote(item, t);

  async function doSave() {
    await onSave(item.piece_id, draft);
    setEditing(false);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, fontFamily: sans }}>
      <PublishLine editing={editing}>{publishState}</PublishLine>
      {/* content */}
      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={14}
          style={{
            width: "100%",
            padding: "14px 16px",
            borderRadius: 10,
            border: `1px solid ${K.accent}`,
            background: K.card,
            fontSize: 13.5,
            lineHeight: 1.6,
            color: K.body,
            fontFamily: sans,
            resize: "vertical",
            outline: "none",
            boxSizing: "border-box",
          }}
        />
      ) : note ? (
        note
      ) : (
        <div
          onCopy={(e) => { e.preventDefault(); onCopyAttempt(); }}
          onCut={(e) => { e.preventDefault(); onCopyAttempt(); }}
          onContextMenu={(e) => { e.preventDefault(); onCopyAttempt(); }}
          style={{
            padding: "14px 16px",
            borderRadius: 10,
            border: `1px solid ${K.line}`,
            background: K.card,
            fontSize: 13.5,
            lineHeight: 1.6,
            color: K.body,
            userSelect: "none",
            WebkitUserSelect: "none",
            MozUserSelect: "none",
          }}
        >
          {/* AA-836 (D6) — rendered, not raw markdown; the Edit textarea keeps the source. */}
          <MarkdownBody text={item.content_text} />
        </div>
      )}

      {/* AA-819 — AUP notice next to the export actions (the drawer covers the page's own line). */}
      {editable && <AiNotice variant="publisher" />}

      {/* actions */}
      {editable &&
        (editing ? (
          <div style={{ display: "flex", gap: 8 }}>
            <Button variant="primary" size="sm" disabled={saving} onClick={doSave}>
              <Save size={12} /> {saving ? t("saving") : t("save")}
            </Button>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => { setEditing(false); setDraft(item.content_text ?? ""); }}>
              <X size={12} /> {t("cancel")}
            </Button>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <WriteOnly>
              <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
                <Pencil size={12} /> {t("edit")}
              </Button>
            </WriteOnly>
            {item.channel === "blog" ? (
              <>
                <Button variant="secondary" size="sm" onClick={() => onExport(item, "text")}>
                  <Download size={12} /> {t("exportText")}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => onExport(item, "html", "document")}>
                  <Download size={12} /> {t("exportHtmlFile")}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => onExport(item, "html", "fragment")}>
                  <Download size={12} /> {t("exportHtmlCms")}
                </Button>
              </>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => onExport(item, "text")}>
                <Download size={12} /> {t("export")}
              </Button>
            )}
          </div>
        ))}
    </div>
  );
}
