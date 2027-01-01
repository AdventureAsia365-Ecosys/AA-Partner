# E-mail, SMS, workflows, tags and campaigns

> Detail page of [CONTEXT.md](../../CONTEXT.md): Modules 5, 9 and 10, tags and coverage, and campaigns.
> Moved from CONTEXT.md on 15/12/2026 (AA-1353), unchanged except that relative links now start from this
> folder; edit it here and keep CONTEXT.md short.

## CRM-17 Module 5 e-mail (AA-945)

Design v3 §6.3 CRM-17 (M5, R24, Q2 4.1), lane §2.8 / §6.5, **as changed by the BYO errata S247** (ADR 0010 decision 9):
send-as through the agency's own **Gmail, Microsoft 365 or SMTP** (send only), `allow_platform_sender` **removed**, sender
kinds `agency_mailbox | system` only. Migration crm-015; code in `app/mail/`, routes in `app/routers/mail.py`; decisions
in `docs/implementation-notes/AA-945.md`. AA-CIS-Infra `crm_mail.tf`: MX `crm-in.<zone>`, the SES receipt rule
`aa-crm-dev-ingest` in the region's one active set (after `e2e-cognito`), the task-role grants on the ingest bucket,
secret `crm/<env>/mail-oauth`.

- **Receive (forward-in)**: an agency forwards or BCCs to `<local_part>@<CRM_INGEST_DOMAIN>` (`GET /crm/v1/mailbox/ingest-address`,
  created on first read as `<slug>-<16 hex>`, 64 random bits). AA's SES stores the raw mail under `raw/` (bucket default SSE-KMS, <= 1
  day); `crm_mail_ingest` parses it (stdlib `email`), finds the agency by `ingest_tx`, threads it (`app/mail/threads.py`:
  In-Reply-To / References hash -> `[ref:<trip mail_token>]` in the subject or `+tag` (card E) -> the sender's blind
  index (the traveller e-mail index) -> Unmatched), stores subject / text / HTML / From / To / the Message-ID under the
  tenant `mail` DEK, keeps PDF / image attachments of at most 7 MiB as documents (`uploaded_by_kind = mail`, only when
  the conversation has a client or trip; else a note code), and deletes the raw object. A Message-ID already stored is
  a duplicate (BCC + forward). Google's forwarding confirmation code goes to the address (shown in Settings > Mailbox).
  A copy of the agency's own sent mail (From = one of its mailboxes **and** SES's verdicts PASS with DKIM / DMARC
  aligned to the From domain, read from SES's own topmost `Authentication-Results`) is stored as a sent outbound
  message; a From that is only claimed is stored inbound. The recipient comes from SES's own topmost `Received ... for`
  line when it has one. A parser error deletes the object; a store error keeps it for the next run until it is 1 hour
  old, then it is dropped (`failed_permanent`); the job pages past failing objects so they never starve new mail.
- **Inbox list** (AA-1333, `app/mail/inbox.py`): `GET /crm/v1/conversations?view=all|needs_reply|unmatched` with `mine`,
  `channel` and a keyset `cursor` lists every thread (clients, suppliers, unmatched; no sales partners; nothing whose
  trip or client is in the trash). "Needs reply" is computed on read (`WAITING_SINCE`), never stored: the first message
  after the newest reply; campaign, workflow and portal mails are no reply, imported history and a STOP never wait.
  Linked rows show the client's name and the trip, no text or address. `GET /conversations/{id}/messages` adds `facts`
  (client name, trip, `closed`) and `can_reply`, and returns the newest 500 messages.
- **Inbox page** (AA-1333, `web/app/(crm)/inbox/page.tsx`, `web/components/inbox/`, URL rules in `web/lib/inbox.ts`): the
  URL holds `view` (default `needs_reply`), `mine`, `channel`, `cursor` and the open conversation `c`. Nothing opens by
  itself and the pane reads a thread once (each read is a `view` event), then hands it to the composer of its channel
  (`MailThread` / `TextThread` with `pane`). Without `can_reply` a sentence stands in the composer's place; an unmatched
  thread has its three results there (`MatchBox.tsx`): link an existing client, a new client and trip (the New trip drawer
  with the sender filled in, then the link), or not a client: Delete / Block sender (e-mail only, owner and agent, both to
  the trash with Undo). A client's thread on no trip can be linked to one of their trips. "Not matched" also lists the
  blocked senders (read on a click) and says after how many days its e-mail goes to the trash. A message whose
  thread is left keeps its Undo on screen (`LeftMessages.tsx`); an unsent text stays in the tab's memory
  (`web/lib/textDrafts.ts`). List and pane stand side by side from 1024 px, one at a time below (`data-inbox` in
  `globals.css`; the page takes the height the shell leaves under the layout's banners).
- **Blocked senders** (AA-1336, `app/mail/blocked.py`, `crm.blocked_sender`): `POST /crm/v1/conversations/{id}/block-sender`
  (owner, agent) blocks the From of the latest inbound message of an unmatched e-mail conversation and moves the
  conversation to the trash in one transaction (409 `conversation_linked`, `channel_not_supported`, `sender_unknown`,
  `sender_is_client`, `legal_hold`); `GET /blocked-senders` (paged, addresses decrypted, one `list_view`),
  `DELETE /blocked-senders/{id}` unblocks. The ingest then keeps nothing of mail from that address that would be
  unmatched (job count `blocked`, no audit row). A reply to a stored message, a trip token and an address of a live
  client (also one two clients share) win over a block; the agency's own copies and history imports ignore it. A client
  erase deletes a block of the client's address.
- **Send (send-as)**: `POST /crm/v1/messages` seals the draft and queues one dispatch row (`message_id`, 10 s Undo);
  the dispatcher's gate runs, then `app/mail/sender.py` (the crm-010 `Sender`) builds the MIME message (trip tag in the
  subject, In-Reply-To the client's latest mail, References ending with the CRM's own Message-ID: Gmail's API replaces
  the Message-ID and the client's reply still threads by References, S252) and sends it through the member's own mailbox, else the agency's
  (`app/mail/providers/`: Gmail `users.messages.send`, Graph `me/sendMail` MIME, SMTP with TLS required on ports
  25 / 465 / 587 / 2525, the host resolved once and the socket opened to that vetted public address (no DNS
  rebinding into the VPC); stdlib `urllib` / `smtplib`, no new dependency). A refresh token the provider rotates
  (Microsoft: on every refresh) is sealed again in place. A send that keeps failing until the dispatch job's last
  attempt fails the message (`retries_exhausted`) and drops the row `send_failed`. A dead token or refused login -> `held_reconnect` (message and dispatch
  row), mailbox + credential `disconnected`, one AA system mail alert to the owners; **never** sent another way (card
  R). Reconnecting (OAuth or SMTP) or a passing health check re-queues the held rows. The sender table
  (`app/mail/senders.py`, `GET /crm/v1/mail/senders`) lists every send path; a unit test fails when one is missing.
- **Reserved `.invalid` recipients** (AA-1014, every environment): an address whose domain is or ends in `.invalid` (RFC 6761; case, whitespace, root dot and IDNA folded, `app/mail/recipients.py`) is never handed to a provider or to AA's SES: a client message ends `failed` / `invalid_tld` (dispatch row `dropped` / `send_failed`), the Test button sends no test mail, `SesMailer` logs the skip; the action that queued the mail (proposal sent, portal invite, code issued, dev echo) is unchanged. A unit test fails when a module of `app/mail` calls a provider without `deliverable()`.
- **Role mailboxes of AA system mail** (AA-1384, business owner decision D16; `app/mail_roles.py`): every AA system mail `SesMailer` sends keeps the From `SES_FROM_ADDRESS` and gets Reply-To its kind's role mailbox, from the CRM setting `crm.platform.mail_role_mailboxes` (crm-096; CIS Platform > Settings, CRM tab; default technical `admin@adventure.asia`, agency `sales@adventure.asia`, supplier `info@adventure.asia`). Every kind today goes to agency members, so every kind answers to the agency mailbox (`KIND_ROLES`); `mailbox_test` is sent by the agency's own mailbox and has none. No copy goes to the role mailbox (the mails carry single-use sign-in links). A broken stored value serves the compiled default (logged); the settings API refuses one (`value_problem`). CIS and Booking e-mail read the CIS key of the same name.
- **Mailboxes**: own (every role, `OWN_MAILBOX_CONNECT`) or the agency's (owner, `INTEGRATIONS_MANAGE`); OAuth with
  PKCE, the state sealed under the agency's mail DEK and bound to the member (`app/mail/oauth.py`, 10 minutes, no
  server-side store); SMTP is logged in once before it is stored, and only after the caller's membership and
  permission for the scope were checked (the check dials a host the caller names). Credentials are `crm.integration_credential` per
  member (crm-015); Disconnect deletes the credential and keeps the mailbox row. A member who leaves the agency (removed by an owner, deactivated
  by the CIS feed or by AA support) loses their own mailbox in that transaction (AA-1441, `app/mail/member_exit.py`):
  `disconnected`, every mail credential of the member deleted, audited `mailbox_disconnect` (reason `member_removed` /
  `cis_membership_removed` / `member_deactivated`) in the owner's access log. The sender also fails a message of a
  member mailbox whose member is not active (`member_inactive`, never another path); workflows, the client portal and
  the sales partner pages then pick the agency mailbox, and the ingest no longer counts that address as the agency's.
- **Work**: conversations by trip / client / Unmatched (`GET /crm/v1/conversations`, ids and counts only, one
  `list_view`; AA-1129: the Unmatched list alone adds the latest inbound message's sender, subject and a 140-character
  preview, opened by the vault with a second `list_view` naming the messages, so a thread with no client can be triaged), a thread decrypted for the agent (one `view`), link an Unmatched thread to a client (`CLIENT_EDIT`),
  drafts autosaved by an id the composer picks (`PUT /messages/drafts/{id}`; only the author; crm-015 lets crm_app
  delete drafts only), Undo within 10 s, a held / failed message back to a draft (`POST /messages/{id}/edit`), saved
  replies (agency-wide: owner via `WORKFLOW_EDIT`; own: every role), the mbox / CSV history import
  (`POST /crm/v1/mail/imports`, raw body, 25 MB; one job per 500-message slice, each slice queues the
  next, so sends and forwarded mail run between slices; the last failed attempt marks the import `failed`). S252: the
  web's Settings > Mailbox "Import mail history" sends the file through the BFF raw route `POST /bff/mail/imports`
  (bytes unchanged, capped at 25 MiB while it streams in) and polls `GET .../imports/{id}`; `/bff/mail/imports*` is
  outside the proxy matcher (`web/proxy.ts`) because Next cuts a proxied body at 10 MiB without an error.
- **Web**: Settings > Mailbox (`components/mail/MailboxSettings.tsx`: connect, SMTP (saved by the page's one Save, AA-1238), Test, Disconnect, who pays, the
  forward-in address and Gmail code, the Microsoft 365 BCC help, the sender table), `/connect/mail/callback` (no side
  effect: hands code + state to Settings > Mailbox, which completes through the BFF), the trip's Messages tab
  (`MessagesPanel.tsx`; its `MailThread` also takes one conversation, AA-1333, like `TextThread` for texts: HTML only in `<iframe sandbox="" srcdoc>` behind a CSP `<meta>` that blocks every remote
  load, autosave every 3 s, Undo, the held chip), `/inbox`
  (below), Settings > Saved replies, the red banner when a mailbox is disconnected.

## CRM-28 Module 9 SMS and WhatsApp (AA-958)

Design v3 §6.3 CRM-28 (M9, §5.4, WF-11), lane `data-privacy-integrations.md` §2.8 group G / §6.4, **as changed by the
BYO errata S247** §1 / §2: the agency's **own Twilio account** only (no AA account, no AA subaccount, no Tech Provider;
AA pays nothing). Migration crm-036; code in `app/messaging/`, routes in `app/routers/messaging.py` and two public
webhook routes in `app/routers/public.py`; decisions in `docs/implementation-notes/AA-958.md`. No Infra change: the
webhook origin is `MESSAGING_HOOK_BASE`, else the first `INTAKE_PAGE_ORIGINS` entry (the client host, whose ALB rule
already sends `/crm/public/*` to the API).

- **Providers** (`app/messaging/providers.py`): one `TextProvider` interface (`send`, `check`, `templates`).
  `TwilioProvider` (Messages API for SMS and WhatsApp, Content API for templates, the account read for health; stdlib
  HTTP through the mail `HttpClient`) and `SandboxProvider`, a deterministic stub with no network, accepted on `dev` /
  `test` / `local` only, so the Dev live check costs $0 (a recipient ending `0000` is refused, `0001` is transient, an
  Auth Token starting `revoked` is revoked; three fixed templates, two approved).
- **Connection** (Settings > Channels, owner, `INTEGRATIONS_MANAGE`; every other role sees status and channels only):
  Account SID + Auth Token (+ optional API key), the SMS sender (E.164, alphanumeric id or Messaging Service SID) and
  the WhatsApp sender. The account is read before anything is stored; the credential is `crm.integration_credential`
  provider `twilio`, agency level, sealed under the `integration` DEK like the AA-945 SMTP login (`Vault.decrypt_secret`
  is lint-allowed in `app/messaging/sender.py` only). A reconnect keeps the hook id, so the URLs pasted into Twilio stay
  valid. Disconnect deletes the credential and, by cascade, the connection and templates. Test button: account read
  now + an optional test message to the owner's own phone (SMS: a short text; WhatsApp: an **approved template**, the
  chosen one or the first service one, values `Test`; none approved -> 409 `template_required`); the incoming webhook
  is checked by a reply (`inbound_check` `pending` until a message arrives after the test, then `ok`). Health states
  `connected | needs_attention | disconnected`.
- **Send**: `POST /crm/v1/messaging/messages` (`MESSAGE_SEND`) stores an outbound `crm.message` (channel `sms` /
  `whatsapp`, text under the mail DEK) and its `crm.message_delivery` row, then queues one `crm_dispatch` row with the
  10 s Undo (Undo / Edit are the AA-945 message routes). WhatsApp free text only inside the 24-hour window opened by the
  client's last inbound message, else **409 `template_required`** (card R); outside it only an `approved` template with
  its variables. A template whose category is not `UTILITY` / `AUTHENTICATION` is **marketing**: 409
  `no_marketing_consent` without the client's current marketing yes, queued with `purpose marketing` so the
  dispatcher's consent gate (`no_consent`) applies at send time too; the composer hides it from such a client. The
  dispatcher (`ChannelSender` routes e-mail to the AA-945 sender, text to `TextSender`) re-checks
  the window, the template, the client's number and the opt-out at send time; a refused token disconnects the
  connection with one owners' alert (`messaging_disconnected`, AA SES); nothing is ever sent another way.
- **Webhooks**: `POST /crm/public/v1/hooks/twilio/{hook_id}` (inbound) and `.../{hook_id}/status`, form-encoded,
  64 KiB. Not under the per-address public limit (Twilio posts every agency's callbacks from one shared address pool,
  and a 429 loses an inbound message for good): only unknown hook ids (404) are counted per address
  (`HOOK_MISSES_PER_MINUTE` 120; a hook id this task already resolved skips that check), and an address over that is
  429 before any work. No `X-Twilio-Signature`: 403 before the database. Each task caches a resolved hook's Auth Token
  (`app.messaging.webhook.HookCache`, 15 min): a bad signature is 403 without the database and never locks the hook
  out; a good one is checked again against the database. `X-Twilio-Signature` is checked with the agency's own Auth Token over the URL the CRM
  printed (never the Host header) and the `AccountSid` must match, before anything is stored: **403
  `invalid_signature`**. Inbound: deduplicated by `MessageSid`; threaded by the sender's phone blind index (one client
  -> their latest conversation on the channel or their latest open trip, else a conversation of the client with no
  trip, linked to one of the client's trips from the Inbox; none or two -> Unmatched); media not kept;
  WhatsApp window = now + 24 h; `STOP` / `START` (and `OptOutType`) set / clear `opted_out_at` on the client's
  conversations of that channel. Status: applied only when its rank is higher (card E: out-of-order callbacks keep the
  latest state); error 21610 marks the conversation opted out. Answer: an empty TwiML `<Response>`.
- **Events** (`app/messaging/events.py`, the seam CRM-29a workflows and CRM-29b tags build on): `message.received` (a
  bell item for the trip owner) and `message.sent` as `crm.metric_event` rows on the trip, ids and codes only, then the
  in-process listeners registered with `subscribe()` (AA-959: the workflow triggers, `app.workflows.triggers.on_message`).
- **Web**: Settings > SMS and WhatsApp (`web/app/(crm)/settings/channels`, `components/messaging/ChannelsSettings.tsx`:
  status, who pays, the two webhook URLs, connect / reconnect, Test, templates + Refresh, Disconnect), the trip's
  WhatsApp / SMS panel (`components/messaging/TextMessagesPanel.tsx`: the thread with delivery states, the window, free
  text or an approved template with its values and preview, Undo, why a channel cannot send), and the Inbox for every
  conversation (above).
- **Dev live check**: `api/scripts/messaging_hook_probe.py` posts a signed Twilio-shaped inbound message or status
  callback to an agency's hook URL (`PROBE_AUTH_TOKEN` = the sandbox connection's token; `--bad-signature` expects 403).

## CRM-29a Module 10 workflows and tasks (AA-959)

Design v3 §6.3 CRM-29a (M10, §5 automation, R2, R9, R20, R44 step 1, Fix B8 Undo, Fix C3 "cancel stops runs"), A-09
Tasks / A-17 Automations, WF-10, BYO errata S247 §1 (nudges to travellers go from the agency's mailbox) and §3 (the
digest is AA system mail). Migration crm-038; code in `app/workflows/`, routes in `app/routers/workflows.py`; decisions
in `docs/implementation-notes/AA-959.md`. CRM-29b (AA-960: tags, system tags, coverage, ready to travel) builds on it.

- **Rules** (`crm.workflow_rule`, `app/workflows/model.py`): a trigger, conditions and 1..20 steps. Triggers:
  `stage_enter` (a stage), `event` (`proposal.viewed` / `option_chosen` / `change_requested` / `accepted`,
  `invoice.payment_claimed` / `overdue` / `unfulfillable`, `message.received` / `message.sent`), `date_anchor`
  (departure, return, stage entered, last activity, created + offset days), `special_date` (a client's birthday,
  passport expiry, trip anniversary + offset; the run is about the client) and `manual` (a task list a member applies,
  R9). Conditions: stages, trip styles, lead sources, destinations, children, AA services, Stage 3 incomplete,
  `tags_any` (CRM-29b, below). Steps: `create_task` (a library kind or a
  custom title; due = anchor + offset, 09:00 local for a date; assignee = the owner of the trip / client or a member),
  `send_email` (an agency message template merged with `{{traveller_first_name}}` ...; transactional or marketing; a
  birthday or trip-anniversary rule's messages are always marketing, 422 `marketing_only` on transactional),
  `send_text` (an approved SMS / WhatsApp template of the agency's Twilio, variables from merge fields; never free
  text; never in a rule started by `message.sent`, 422 `message_loop`), `set_field` (`waiting_on`, the trip owner),
  `wait` (days / hours, or until a trip date). Message loops: a text a workflow sent (dispatch `origin workflow`)
  starts no rule, and a message rule starts at most one run per trip per 12 hours (`triggers.MESSAGE_COOLDOWN_HOURS`). The owner edits
  (`WORKFLOW_EDIT`: create, install from the library, edit with `version`, active / paused / archived; a rule with a
  send step needs its template before it is switched on, 409 `templates_missing`); owner and agent apply
  (`WORKFLOW_APPLY`: a task list to trips with a dry run, stop a run); everyone reads.
- **AA library** (`app/workflows/library.py`, code with key + version, worded by the web `wf.tpl.<key>`): arrival flight
  T-48 h (R44), Stage 3 nudge T-21, pre-departure checklist, quiet client (3 days), reply to a client's text, review after
  the trip, birthday greeting, passport expiring (200 days), trip anniversary, visa and documents task list. One live
  rule per template; a template that sends starts paused until its message template is picked.
- **Runs** (`crm.workflow_run`): one per rule and **trigger key** (`stage:<history id>`, `event:<event or message id>`,
  `date:<trip id>:<anchor>:<offset>:<date>`, `special:<code>:<client id>:<date>` (the anniversary
  `special:trip_anniversary:<trip id>:<date>`), `manual:<request id>:<trip>`; every key names its subject, so two trips
  or clients on one date each get their run; UNIQUE, so a tick or a signal that runs twice starts nothing twice, card
  E). Started inside the change that triggers them
  (`app/workflows/triggers.py`: `app.stages.move` and the date rule and a new inquiry, `app.proposals.events.record`,
  the AA-958 message listener; each start in a savepoint, a failure never fails the change); a member's move or apply
  starts the run after the Undo window (20 s, Fix B8) and Undo of the move stops it (`undone`). The trip cancel's hook
  (`app.cancellation.CANCEL_HOOKS`, registered by `triggers.install()` in `app.main`) stops every active run of the
  trip (`trip_cancelled`, counted in the dry run's `workflows_stopped`). The engine (`app/workflows/engine.py`) stops a
  run itself when the rule is archived, the trip is lost (unless the rule starts on Lost), trashed, cancelled or
  cancelling, or the client is trashed or archived (`archived`); a paused rule's runs wait. Each step is logged as a
  code (`created`, `already_open`, `queued`, `skipped_no_consent`, ...); a database error fails the run once
  (`step_failed`). Marketing sends without the client's current marketing yes are **not sent**, logged
  `skipped_no_consent` and audited `workflow_send` denied (card R); the dispatcher's gate checks again at send time.
  Workflow mail leaves from the trip owner's mailbox, else the agency's; a missing / disconnected mailbox holds it
  (`held_reconnect`); dispatch rows are `origin workflow` (no Undo delay).
- **Tasks** (`app/workflows/tasks.py`): `GET /tasks` buckets Overdue / Today / Next 7 days / Later / Waiting for dates
  in the agency's timezone (scope mine / team / trip / client, or done in 7 days; one `list_view`); a custom task
  (kind `custom_<hex>`: a member's own, or a workflow step's with the suffix fixed per rule and step) carries its title
  under the vault DEK; a task names a trip or a client, never both. Due dates anchored on departure / return follow the
  trip's dates (the hourly tick and every date change, `tasks.redate`) unless a member set the date by hand
  (`due_overridden`, R20). `GET /tasks/{id}` of `confirm_arrival_flight` adds the trip's arrival flights with a public
  status link (flight numbers opened and audited). The source (`workflow`, `manual`, `aa_event`, `system`) is derived.
- **Digest** (`app/workflows/digest.py`, `crm_task_digest`): the owner's switch `tenant_settings.task_digest` (default
  off); at 07:00 local each active member with open tasks gets the counts (overdue, today, 7 days, waiting) through
  AA's SES (`task_digest`), no client, trip or task text.
- **Web**: `/tasks` (`components/workflows/TasksBoard.tsx`: buckets, sources, Done / Reopen, reassign in the team view,
  New task, the T-48 h flight links, the digest switch for the owner), `/automations`
  (`components/workflows/AutomationsBoard.tsx` + `RuleEditor.tsx`: rules with trigger and steps in words, preview count,
  switch on / pause / archive, the editor, the library), the trip page's Automations panel
  (`components/workflows/TripWorkflows.tsx`: runs with each step's outcome, stop, Check then Apply a task list).

## CRM-29b tags, system tags, coverage, ready to travel again (AA-960)

Design v3 §6.3 CRM-29b (R3 tags + tag workflows, R29 system-tag workflows, R30 missing-workflow badge, R36 ready to
travel again; card R "a workflow on an archived contact is suppressed", card E "bulk apply previews the count; the R36
list explains its reasons"). Migration crm-061 (expand); code in `app/tags/` and `app/workflows/coverage.py`, routes in
`app/routers/tags.py` and `GET /workflows/coverage`; decisions in `docs/implementation-notes/AA-960.md`.

- **Tags** (`crm.tag`, `crm.tag_link`): kind `agency` (the agency's words) | `system` (computed, codes `sys_*`, guard
  CRM55: only a `job:` / `platform:` / `seed:` actor writes them); `applies_to` trip | client; a fixed `code` made once
  from the first name (`app.tags.model.code_for`: ASCII `a-z0-9_`, never `sys_`), so renaming keeps rules working; tone
  = a kit badge tone; an archived agency tag keeps its links and is not offered. A link names exactly one trip or
  client (its tag's subject), source member | system (+ `reasons`). Never trashed: removing deletes; every key
  cascades (tag, trip, traveller); hold rule 4h on links (CRM10 -> 409 `legal_hold`).
- **Who** (`app/permissions.py`): `tag_apply` every role (tag one record, a new tag from the picker), `tag_bulk_apply`
  owner + agent, `tag_manage` owner (rename, recolour, archive, delete), `marketing_view` owner + agent.
- **Bulk** (`POST /tags/{id}/bulk`): add / remove on explicit ids or a filter (trips: stage / owner / tag; clients:
  archived / owner / tag), at most 500. The dry run is the preview: `count`, `already`, `held` (remove skips held
  records), `archived_suppressed` (archived clients tagged without automations), a sample; the apply sends the
  previewed `expected` count back, another count is 409 `count_changed`.
- **Tag workflows**: trigger `event` + `trip_tag.added` (about the trip; other trip conditions apply) or
  `client_tag.added` (about the client, like a special date), always with `conditions.tags_any` (422 `tags_required`;
  codes must be the agency's tags of that subject or a known system code, 422 `tag_not_found`). A new link starts
  each matching active rule once (`app.workflows.triggers.on_tag_added`, key `tag:<link id>`); on an archived client
  nothing starts and each rule's start is audited `workflow_start` denied `client_archived` (card R); the engine also
  stops a client run once the client is archived (CRM-29a). `tags_any` is also a plain trip condition of any rule.
- **System tags** (`app/tags/system.py`, step 6 of the hourly `crm_workflow_tick`, in a savepoint): R29 trip tags from
  the AA catalogue cache (`crm.aa_catalog_tour`, served tours only) of the trip's live AA lines and AA options: day /
  multi-day, the CIS activity vocabulary (8 codes), easy / challenging; reasons = the tours. R36 `sys_ready_to_travel`
  on a client at the special-date hours: a completed trip with an end date, no open trip, home >= 9 months; reasons =
  months home, repeat traveller, anniversary within 60 days, new live AA tours in a country they travelled to. New
  links start the tag workflows; stale links are deleted unless held.
- **Coverage** (R30, `GET /workflows/coverage`, computed on read): per active `stage_enter` / `trip_tag.added` rule, the
  live trips in that state that match its conditions and never had a run of it, plus `by_trip`. [Run] = the existing
  apply (dry run first).
- **R36 list** (`GET /marketing/ready-to-travel`, owner / agent): live, not archived clients with the system tag, the
  reasons, the last completed trip, the marketing consent state (`yes` / `no` / `unknown`); names opened and the view
  audited (`list_view`, `ready_to_travel`). The agency's own marketing; AA never reads it.
- **Lists**: the client directory filters by a client tag (`?tag=<code>`) and returns each client's tags; the pipeline
  board cards carry their trip's tags.
- **Web**: `components/tags/TagBar.tsx` (trip page and client page: agency tags, system tags with reasons, add / new
  tag), `BulkTagButton.tsx` (pipeline column header, clients directory: Preview then Apply), `TagsSettings.tsx`
  (`/settings/tags`), `CoveragePanel.tsx` (`/automations`, under the pipeline board; cards get a "Missing automation"
  badge), `/marketing` (Ready to travel again; the campaigns of CRM-36, AA-968), the automation editor's tag trigger and
  tags condition. Words in `lib/i18nTags.ts` (system tags by code `tag.sys.<code>`, reasons `tag.reason.<code>`).

## CRM-36 campaigns (AA-968)

Design v3 §6.3 CRM-36 (R14 consent campaigns, A-15 Marketing, C-11 preferences / unsubscribe; card R "contacts
without consent are excluded; an unsubscribed contact re-imported stays suppressed", card E "a list over the mailbox
daily limit is spread over days"), as changed by the S279 review (root ADR 0019 d21 content gate; the CRM fan-out of a
retired AA tour, AA-1093 part 1, instead of the d20 event). Migrations crm-073 (expand) and crm-074 (contract, settings);
code in `app/campaigns/`, routes in `app/routers/campaigns.py` and three public routes in `app/routers/public.py`;
decisions in `docs/implementation-notes/AA-968.md`. **Feature key**: every write needs the `campaigns` feature
(`crm.tenant_entitlement.allowed_features`, projected from the CIS `crm.campaigns` entitlement), off for every agency
until AA allows it after the independent review (AA-969).

- **Who**: owner and agent (`marketing_view` reads, `campaign_send` writes and sends); the assistant neither.
- **BYO**: a campaign names one of the agency's own mailboxes (the agency mailbox or the member's own, never another
  member's personal one: checked at save and at schedule against the caller, 409 `invalid_mailbox`); it is sent by the
  AA-945 sender through that mailbox only (no AA sender, card R of CRM-17). The send pass holds `no_mailbox` a
  campaign whose mailbox is deleted or belongs to a member no longer active, and queues nothing while the mailbox is
  `disconnected` (counted `mailbox_disconnected`; the campaign stays live).
- **d21 content gate** (`app.campaigns.model.content_gate`, no LLM; at save, at schedule and on each send day): an AA
  subject (a served AA tour, a listed AA campaign block `crm.aa_content` kind `campaign_block`, or brand content);
  every web link goes to an AA tour page of the client host (`<INTAKE_PAGE_ORIGINS[0]>/trip/<tour key>`, a tour the
  campaign names) or to the TripPlanner site (`TRIPPLANNER_SITE_ORIGIN`; empty = planner links refused); brand content
  has no such link; `mailto:` / `tel:` pass. Codes are worded by the web (`camp.gate.<code>`).
- **Plan** (`app.campaigns.audience`, at schedule): live, not archived clients (with one of the campaign's client tags
  when it names some): `no_email`, `no_consent` (latest marketing consent row not a yes), `suppressed` (the e-mail
  blind index on `crm.campaign_suppression`) are left out and counted; above `crm.campaign.max_recipients` 409
  `audience_over_cap`; the caller sends back the previewed count (409 `count_changed`). The eligible clients are
  spread from the start day at `crm.campaign.mailbox_daily_limit` a day (the agency's own value or the platform's)
  minus what the agency's other campaigns planned or queued on that mailbox (`model.spread`).
- **Send**: `crm_campaign_tick` (jobs table). Each mail ends with the unsubscribe lines (`/c/u/<token>` on the client
  host) and carries `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058; the sender
  opens `campaign_recipient.unsubscribe_url_enc`). The dispatcher's gate drops a marketing e-mail to a suppressed
  address (`no_consent`), workflows included. A mailbox's room on a day counts every campaign mail that leaves it that
  day (queued that day, still waiting from an earlier day, or sent that day), so a reconnect never sends more than a
  day's limit.
- **Hold and cancel take back the unsent mails** (`app.campaigns.send.withdraw`): dispatch rows still `queued` or
  `held` (`held_reconnect`, `no_sender`) go `cancelled` / `undone`, their messages `failed` / `campaign_stopped`, so a
  reconnected mailbox never sends a held or cancelled campaign's mail; held -> the clients back to `planned`,
  cancelled -> skipped `cancelled`.
- **Retired tour**: the `crm_tour_retired_fanout` job holds every scheduled or sending campaign naming the tour
  (`app.campaigns.send.pull_retired`, `aa_tour_retired`); the send pass also holds one whose tour is not served.
- **Unsubscribe** (`app.campaigns.unsubscribe`, `app.campaigns.link_tx.campaign_unsubscribe_tx`, actor `campaign_unsubscribe:<id>`,
  audit kind `traveler`): `GET /crm/public/v1/unsubscribe/{token}` (agency name, subscribed or not), `POST` (the page's
  button and the mail program's one-click POST; not under the per-address public limit, an unknown token is 404):
  a `marketing` consent row false (source `portal`), `traveler_profile.marketing_ok` false, the address on
  `crm.campaign_suppression`; `POST .../resubscribe` (the client's own yes) lifts it. A locked agency still honours
  an opt-out. The import (AA-962) records no marketing yes for a new client whose address is suppressed (row code
  `marketing_suppressed`).
- **Web**: `/marketing` Campaigns panel (`components/campaigns/CampaignsPanel.tsx`: list with state, hold reason and
  counts; the editor with mailbox, AA tours search, AA campaign text, brand switch, client tags, subject and text, the
  gate codes, "Check who gets it" and Schedule; cancel with a confirm), the public page `/c/u/[token]`
  (`UnsubscribePage.tsx`, `unsub.*` strings only, no-referrer). BFF routes `campaigns*` (card AA-968).
