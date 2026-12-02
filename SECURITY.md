# Security

OpenGYM-B is a private fork used by its owner and a few friends: an Android app that keeps the
data on the device and syncs it to one Supabase project.

## Reporting
Open a private security advisory on the repository, or tell the owner directly. Do not open a
public issue for a vulnerability.

## What protects the data
- **Auth:** Google OAuth (PKCE) through Supabase. No passwords, no service-role key in the app.
- **Row-level security:** each user reads and writes only their own rows (`migrations/001`);
  admins may read others' (`is_admin()`). Users cannot change their own role or flags
  (`migrations/004`, trigger `guard_profile_privileged_columns`).
- **Sync writes** go through `push_state` (`migrations/005`): pinned to the caller, compare-and-set
  on a revision, request ledger and revision columns closed to clients.
- Tests: `supabase/tests/security.test.mjs` and `sync-v2.test.mjs` (`npm run test:db`).

## Out of scope
Data on a rooted or compromised phone; the exported backup files once shared by the user.
