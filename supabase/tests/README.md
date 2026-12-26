# Staging test pack — Tier 1 security verification

Everything here targets an **isolated Supabase Cloud staging project only**.
Local Docker is **not** the selected environment. Production
(`dobzgerjknypvdhotcgk`) must never be used as a substitute, and the REST
test script refuses to run against it.

> **Migration execution is NOT yet authorised.** This pack prepares and
> verifies; applying any migration to staging (or production) awaits explicit
> owner approval.

## 1. Staging project requirements

The owner creates a **separate** Supabase Cloud project (separate ref,
database, credentials — no shared data or secrets with production), then:

1. **Verify the project ref manually** in the staging dashboard:
   *Settings → General → Project Ref*, and confirm the project URL is
   `https://<that-ref>.supabase.co`. The ref is not a secret; the keys below
   are.
2. **Configure staging-only environment variables** (names only here — set
   the values in your shell / staging CI secrets / host secret store, never
   in git, logs, or chat):

   | Variable | Purpose |
   |---|---|
   | `STAGING_EXPECTED_REF` | Exact staging ref; the test script requires the URL hostname to match it exactly |
   | `STAGING_SUPABASE_URL` | `https://<staging-ref>.supabase.co` |
   | `STAGING_PUBLISHABLE_KEY` | Staging publishable key (browser-safe, RLS-enforced) |
   | `STAGING_TEST_PASSWORD` | Password for the seeded staging test accounts (no default exists in the script) |
   | `SUPABASE_SERVICE_ROLE_KEY` | **Staging app server only** (its own `.env` file / host secrets). Never in frontend code, never in this test script |
   | `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Set to the *staging* values only when running a staging app instance |

   Keep production deployment commands and production env files completely
   separate from staging ones. Note `supabase/config.toml` currently names
   the production project — do not `link`/`db push` from this repo without
   explicitly selecting the staging ref (approval-gated step).

3. **Seed the staging accounts — only AFTER migrations (Section 2).**
   `supabase/config.toml` has `[db.seed] enabled = false`, and on a hosted
   project `seed.sql` never runs automatically (its auth-users section is
   local-only). Correct hosted sequence: (a) apply all migrations first
   (the profile-creation trigger the auth users rely on comes from 00001);
   then (b) create/import the demo auth users with the Admin API script
   `npm run seed:users`, using the **staging** service-role key from staging
   env only; then (c) load the remainder of `seed.sql` in the staging SQL
   Editor. Skipping (b) is the usual cause of “Incorrect email or password”.

## 2. Planned execution order (awaiting authorisation — do not run yet)

1. Apply migrations to the **fresh** staging project in filename order:
   00001 → 00002 → … → 00014 (00009 included; it is only ambiguous against a
   pre-existing database with unknown history).
2. Run `supabase/tests/tier1-preflight.sql` (read-only) — policies/index/
   trigger in hardened form. Note: on a brand-new project the
   `supabase_migrations.schema_migrations` history table may not exist
   before the first migration is applied, so §A of the preflight can error
   until migrations exist; an error there on a fresh project is expected,
   not a failure. After migrations, §A becomes the authoritative record.
3. Seed staging accounts (Section 1, step 3 sequence).
4. Run the REST tests (below).
5. Manual app-level checks (Section 4).

**Rollback on cloud staging:** delete and recreate the staging project from
the migration files (it holds no irreplaceable data). Production later:
PITR/`pg_dump` backup first, forward-only migrations (fixes ship as new
numbered files, never edits) — separate approval.

## 3. REST tests (automated)

```bash
STAGING_EXPECTED_REF=<staging-ref> \
STAGING_SUPABASE_URL=https://<staging-ref>.supabase.co \
STAGING_PUBLISHABLE_KEY=sb_publishable_... \
STAGING_TEST_PASSWORD=<value from your staging seed> \
node supabase/tests/tier1-rest-tests.mjs
```

Fail-closed behaviour: the script validates the expected ref and URL
**before any HTTP request** — the URL must be exactly
`https://<expected-ref>.supabase.co` (no port, path, query, fragment or
trailing slash); missing, malformed, mismatched, or production refs are
rejected; an arbitrary non-production URL is never accepted. Every call
uses the acting account's own token (admin / authorised staff /
unauthorised staff are distinct fixtures); no service-role key is used by
this script, and no credential is printed. Every request has a timeout
(15s; 20s for cleanup), and a timeout is reported as a failure, never a pass.

**Exit codes:** `0` all executed tests passed, `1` any FAIL or cleanup
failure, `2` configuration error (no HTTP made). Skipped tests
(`SKIP-APP-REQUIRED`) count neither as passes nor failures.

**Strict negative assertions:** HTTP 401, 5xx and unrelated 404s never
count as authorisation proof. Expected denials: T1 storage read — 403 or
404 (Storage hides denied objects; existence is first proven by an
authorised 200 read), document-row probe — 200 with zero rows; T3 forged
signature insert — 403 (RLS/pg 42501); T5 illegal status jump — 400 with
pg P0001 (guard trigger) or 403.

Fixtures carry a unique run id and are tracked immediately after creation;
cleanup runs from a `finally` block (ordinary exceptions included) and
deletes only records/objects created by that run (exact id/path filters,
FK-safe order), reporting anything retained. **Limitation:** `finally`
cannot run after forced process termination (SIGKILL) or machine
shutdown — retained fixtures from such a run must be deleted manually by
their `TEST-T1-<RUN_ID>` titles / `<RUN_ID>` paths.

Covers: unauthorised confidential storage read, authorised reads, illegal
status jump, draft metadata edit, forged + duplicate signature insert
attempts. Sequential/parallel signing and issuance go through server
actions, so they are reported `SKIP-APP-REQUIRED` (never counted as passes)
and are verified by Section 4.

## 4. Manual app-level checklist (staging app + staging service key + fixtures)

Prereqs: point a **staging app instance** at the staging project with the
staging service-role key in its server-only env; configure one workflow
(Settings → Document workflows) with a review step + a sign step; enrol a
signer's signature profile (Settings → My signature, upload
`samples/RCA_Sample_Signature.png`) and verify it (Settings → Document
verifications).

1. Create a confidential-category document, upload
   `samples/RCA_Sample_Document.pdf`, submit.
2. Approve the review step as the assigned reviewer (separate account).
3. Sign as the designated signer (own verified profile) → confirm a stamped
   **new version** appears, hash prefix shown, status partially/fully signed.
4. Issue the document (configure/issue authority) → status Issued.
5. Tamper check: attempt direct REST PATCH of the signed version row →
   trigger must reject; attempt storage overwrite of the signed object →
   must fail.
6. Parallel signing: two sign steps in one parallel group, sign as both
   signers → one signature row per step; signing the same step twice must
   be refused.
7. Signature-profile photo ≠ avatar: signing uses the signature asset from
   the private `signatures` bucket, never the staff avatar.
