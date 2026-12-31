// web/lib/textDrafts.ts
// AA-1333 — the unsent WhatsApp / SMS text of each conversation, in this tab's memory only. E-mail drafts are saved by
// the API; texts have no draft route, so without this a half-written text was gone when another thread was opened.
// A reload or signing out empties it. Written by effects and handlers only, never while the server renders.

import { newDraftId } from "./mail";

export interface TextDraft {
  draftId: string;
  body: string;
  templateSid: string;
  values: Record<string, string>;
}

const drafts = new Map<string, TextDraft>();
/** The text of each conversation whose Send has no answer yet. */
const onTheWay = new Map<string, TextDraft>();

export function readTextDraft(conversationId: string | null): TextDraft | null {
  return (conversationId && drafts.get(conversationId)) || null;
}

/** Keeps what is written; an empty composer keeps nothing. */
export function keepTextDraft(conversationId: string, draft: TextDraft | null): void {
  if (draft && (draft.body.trim() || draft.templateSid)) drafts.set(conversationId, draft);
  else drafts.delete(conversationId);
}

export function sendingTextDraft(conversationId: string, sent: TextDraft): void {
  onTheWay.set(conversationId, sent);
}

/** The answer to Send is there. A refused text is a draft, also when an Undo put another one in its place meanwhile. */
export function answeredTextDraft(conversationId: string, sent: TextDraft, ok: boolean): void {
  onTheWay.delete(conversationId);
  if (!ok && drafts.get(conversationId)?.draftId !== sent.draftId) restoreTextDraft(conversationId, sent);
}

const sameWords = (a: TextDraft | undefined, b: TextDraft | undefined) =>
  !!a && !!b && a.draftId === b.draftId && a.body === b.body && a.templateSid === b.templateSid;

/** The message was sent after its thread was left: it is no draft any more. Words written since stay, under a new id. */
export function sentTextDraft(conversationId: string, sent: TextDraft): void {
  const now = drafts.get(conversationId);
  if (now?.draftId !== sent.draftId) return;
  if (sameWords(now, sent)) drafts.delete(conversationId);
  else drafts.set(conversationId, { ...now, draftId: newDraftId() });
}

/** Undo from outside the thread: the text is a draft again, ahead of anything written there since. A template and a text
 *  cannot stand together: the written words win, because a template can be picked again. False when something of the two
 *  was left out, so the page can say so. A text whose Send has no answer yet is not joined: it may have gone. */
export function restoreTextDraft(conversationId: string, undone: TextDraft): boolean {
  const now = drafts.get(conversationId);
  if (!now || sameWords(now, onTheWay.get(conversationId))) {
    drafts.set(conversationId, undone);
    return true;
  }
  if (!undone.templateSid) drafts.set(conversationId, now.templateSid ? undone : { ...undone, body: `${undone.body}\n\n${now.body}` });
  return !undone.templateSid && !now.templateSid;
}

export function clearTextDrafts(): void {
  drafts.clear();
  onTheWay.clear();
}
