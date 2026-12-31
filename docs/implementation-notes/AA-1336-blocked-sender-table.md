# AA-1336: the table of blocked senders

The other slices of the issue: [AA-1336.md](AA-1336.md).

## 31/12/2026 (S329): the table of blocked senders

### Decisions

- **One row per agency and address**: the blind index the ingest already computes for a From address, and the address
  sealed under the vault DEK so the agency can see whom it blocked. Another agency's block never matters.
- **An unblock deletes the row**; the trash columns are only the base template's.
- **It goes with the agency's settings row** (cascade), so `crm.erase_subject` is not replaced.

### Changed

- Migration `119_blocked_sender.sql` (expand). It ships in one PR with the block-sender API that reads it (root ADR 0017).

### Should know

- An agency without a settings row must get one before the first block (the foreign key), like tags and visa templates.
