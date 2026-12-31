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

export function readTextDraft(conversationId: string | null): TextDraft | null {
  return (conversationId && drafts.get(conversationId)) || null;
}

/** Keeps what is written; an empty composer keeps nothing. */
export function keepTextDraft(conversationId: string, draft: TextDraft | null): void {
  if (draft && (draft.body.trim() || draft.templateSid)) drafts.set(conversationId, draft);
  else drafts.delete(conversationId);
}

/** The message was sent after its thread was left: it is no draft any more. Words written since stay, under a new id. */
export function sentTextDraft(conversationId: string, sent: TextDraft): void {
  const now = drafts.get(conversationId);
  if (now?.draftId !== sent.draftId) return;
  if (now.body === sent.body && now.templateSid === sent.templateSid) drafts.delete(conversationId);
  else drafts.set(conversationId, { ...now, draftId: newDraftId() });
}

/** Undo from outside the thread: the text is a draft again, ahead of anything written there since. */
export function restoreTextDraft(conversationId: string, undone: TextDraft): void {
  const now = drafts.get(conversationId);
  if (!now) drafts.set(conversationId, undone);
  else if (!undone.templateSid && !now.templateSid) drafts.set(conversationId, { ...undone, body: `${undone.body}\n\n${now.body}` });
}

export function clearTextDrafts(): void {
  drafts.clear();
}
