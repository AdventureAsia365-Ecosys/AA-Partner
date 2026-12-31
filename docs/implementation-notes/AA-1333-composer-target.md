# AA-1333: the message composers take a target (slice S2a)

## Decisions

- `MailThread` and `TextThread` are the thread and composer the trip page already had, now for a trip or for one
  conversation. `MessagesPanel` and `TextMessagesPanel` stay the trip's cards and only pass a trip target, so the Inbox
  pane does not need a third composer.
- Each target has its own composer (React `key`): another conversation is another person, so no text, draft id, late
  answer or refused message of the thread left behind reaches it. Typed e-mail text is saved in its own thread on the
  way out.
- An e-mail refused after its thread was left is kept as that thread's draft (it would be lost: the thread is no longer
  on screen).
- A conversation target of the text composer names its channel and has no channel tabs.

## Changed

- `web/components/mail/MessagesPanel.tsx`, `web/components/messaging/TextMessagesPanel.tsx` (split into a hook and
  small parts, under the complexity limit), `web/lib/mail.ts` (`ThreadTarget`). New `web/tests/threadTarget.test.ts`.

## Tradeoffs

- The trip page has no visual change; its threads still share one composer that is emptied on a switch, with Undo beside
  Send. In a conversation target, Undo leaves the screen with its thread (the message is sent after the 10 seconds).

## Should know

- The wrong-person bug on switching e-mail threads was fixed before this slice (see `AA-1333.md`, "First fix"); this one
  covers the same risk for conversation targets.
- WhatsApp and SMS have no saved drafts, so an unsent text is lost when its conversation is left, as when the trip page
  is left today.

## Added after review

- A message the server refuses while its thread is still open is saved by the autosave again (Send had cancelled it), so
  leaving the thread afterwards keeps the last words. Test: `threadTarget.test.ts`, "still saved when the thread is left".
