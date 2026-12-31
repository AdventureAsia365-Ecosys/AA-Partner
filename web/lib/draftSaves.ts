// web/lib/draftSaves.ts
// AA-1333 — an e-mail draft that is still being saved when its thread is left. The thread is read again only after that
// save has ended: read earlier, it would open with the older words, and typing on would replace the last ones.

const saves = new Map<string, Promise<unknown>>();

/** Notes a save that outlives its composer. */
export function savingDraft(conversationId: string | null, save: Promise<unknown>): void {
  if (!conversationId) return;
  const before = saves.get(conversationId);
  const all = Promise.allSettled([before, save]).then(() => {
    if (saves.get(conversationId) === all) saves.delete(conversationId);
  });
  saves.set(conversationId, all);
}

/** Resolves once nothing written to this conversation is being saved any more (a save that failed counts as ended). */
export async function draftSaved(conversationId: string): Promise<void> {
  await saves.get(conversationId);
}
