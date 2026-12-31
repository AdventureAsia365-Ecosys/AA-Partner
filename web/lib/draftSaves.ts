// web/lib/draftSaves.ts
// AA-1333 — what is still being written to a conversation when it is left: a draft being saved, a Send without its
// answer. The conversation is read again only after that has ended: read earlier, it would open with older words, and
// typing on would replace the last ones or a message that has gone. Words that could not be saved stay in this tab's
// memory; a reload or signing out empties it.

/** How long an opened conversation waits for that before it says so and offers Retry. */
export const DRAFT_WAIT_MS = 10_000;

const saves = new Map<string, Promise<unknown>>();

/** Notes a write that may outlive its composer. */
export function savingDraft(conversationId: string | null, save: Promise<unknown>): void {
  if (!conversationId) return;
  const before = saves.get(conversationId);
  const all = Promise.allSettled([before, save]).then(() => {
    if (saves.get(conversationId) === all) saves.delete(conversationId);
  });
  saves.set(conversationId, all);
}

/** True once nothing is being written to this conversation any more (a failed write has ended too); false when that
 *  takes too long. */
export async function draftSaved(conversationId: string): Promise<boolean> {
  const save = saves.get(conversationId);
  if (!save) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => {
    timer = setTimeout(() => done(false), DRAFT_WAIT_MS);
  });
  const ended = await Promise.race([save.then(() => true), late]);
  clearTimeout(timer);
  return ended;
}

export interface EmailDraft {
  draftId: string;
  subject: string;
  body: string;
}

const unsaved = new Map<string, EmailDraft>();

/** The words of an e-mail whose last save did not get through. */
export function readUnsaved(conversationId: string): EmailDraft | null {
  return unsaved.get(conversationId) ?? null;
}

export function keepUnsaved(conversationId: string, draft: EmailDraft): void {
  unsaved.set(conversationId, draft);
}

/** The draft was saved, sent or discarded. */
export function forgetUnsaved(conversationId: string | null, draftId: string): void {
  if (conversationId && unsaved.get(conversationId)?.draftId === draftId) unsaved.delete(conversationId);
}

/** For tests: one test leaves nothing to the next. */
export function clearDraftSaves(): void {
  saves.clear();
  unsaved.clear();
}
