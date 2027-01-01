# AA-1336: block the sender of unmatched e-mail, API

The other slices of the issue: [AA-1336.md](AA-1336.md).

## 31/12/2026 (S329): block a sender, API

### Decisions

- **From an unmatched e-mail conversation only**, by its latest inbound message: the sender the inbox shows. The answer
  names the address, so the page can say whom it blocked.
- **One transaction** with the move to the trash: a legal hold refuses the whole call.
- **Client mail is never lost.** A reply header, a trip token or a live client's address wins over a block. Two clients
  who share an address are "unmatched" for the threading, so the ingest asks for a live client once more.
- **The question comes after the threading**, inside its savepoint: a block made while the mail waited for the
  conversation is seen, and a conversation the threading opened is rolled back.
- **A dropped mail leaves a count, no row**: no audit event per mail (the agency's own mailbox still has the original).
- **Who**: owner and agent, as for the delete; the list and the unblock too.
- **An erased client's address is unblocked**, or the block would keep it readable.

### Changed

- API: `POST /crm/v1/conversations/{id}/block-sender`, `GET /crm/v1/blocked-senders`, `DELETE /crm/v1/blocked-senders/{id}`;
  `blocked_count` in the `crm_mail_ingest` result; readiness needs the `crm.blocked_sender` migration.
- Web: only the access log words (`sender_block`, `sender_unblock`, two refusal reasons). The buttons: [AA-1333.md](AA-1333.md), slice S3.

### Tradeoffs

- SMS / WhatsApp numbers cannot be blocked here: STOP / START must keep working.
- Undo of a block is two calls: restore the conversation, delete the block.

### Should know

- Restoring the conversation alone does not unblock the sender.
- The address is sealed under the vault DEK (not the mail DEK), so the agency export opens it without a special case.
- Readiness names the migration by a real number (`crm-119`: the settings row of the sweep takes 118), not a placeholder:
  the readiness tests and the preflight read a number. If the table ships under another one, `mig_number.py --map` moves it.
