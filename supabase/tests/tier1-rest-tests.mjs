/**
 * Tier 1 REST-level security tests (run against STAGING only).
 *
 * Required environment (set these in your shell / staging CI secrets —
 * never commit them, never paste them into chat):
 *   STAGING_EXPECTED_REF       exact staging project ref (20 chars).
 *                              Must match the hostname of STAGING_SUPABASE_URL
 *                              exactly; the production ref is always rejected.
 *   STAGING_SUPABASE_URL       https://<staging-ref>.supabase.co
 *   STAGING_PUBLISHABLE_KEY    staging publishable (anon-equivalent) key.
 *   STAGING_TEST_PASSWORD      password for the seeded staging test accounts.
 *                              No default: supply the value your staging seed
 *                              used, via the environment only.
 *
 * Safety model (fail closed, before any HTTP request):
 *   - STAGING_EXPECTED_REF is required and must be a well-formed ref that is
 *     not the production ref.
 *   - STAGING_SUPABASE_URL must parse as https, carry no embedded credentials,
 *     and its hostname must be exactly `<STAGING_EXPECTED_REF>.supabase.co`.
 *     The ref extracted from the hostname must equal the expected ref.
 *     An arbitrary non-production URL is never accepted as proof of staging.
 *   - Tokens and passwords are never printed.
 *   - This script never uses a service-role key. Every call uses the
 *     short-lived access token of the account on whose behalf it acts
 *     (admin test user / authorised staff / unauthorised staff are kept
 *     distinct). Service-role credentials belong only to the staging app
 *     server environment and are exercised by the manual checklist.
 *
 * Fixtures: every record/object created carries this run's unique id in its
 * title/storage path and is tracked in `fixtures`. Cleanup deletes ONLY
 * those tracked ids/paths (exact `id=eq.` / exact object path filters) with
 * the owning account's token. Anything that cannot be proven to belong to
 * this run is retained and reported, never deleted.
 *
 * Requires the staging DB to have migrations applied and the seeded demo
 * users (admin@rca.rw, staff.one@rca.rw, staff.two@rca.rw). Run once BEFORE
 * 00014 to record the vulnerable behaviour and once AFTER to see it closed.
 * Signing/issuance flows that go through server actions are reported as
 * SKIP-APP-REQUIRED — see README manual checklist.
 */
import { randomUUID } from 'node:crypto';

const PROD_REF = 'dobzgerjknypvdhotcgk';
const BASE = process.env.STAGING_SUPABASE_URL;
const KEY = process.env.STAGING_PUBLISHABLE_KEY;
const PASSWORD = process.env.STAGING_TEST_PASSWORD;
const EXPECTED_REF = process.env.STAGING_EXPECTED_REF;

function failClosed(message) {
  console.error(`REFUSING TO RUN: ${message}`);
  process.exit(2);
}

// --- Fail-closed staging verification (runs before ANY HTTP request) -------
if (!EXPECTED_REF) failClosed('STAGING_EXPECTED_REF is not set.');
if (!/^[a-z0-9]{20}$/.test(EXPECTED_REF)) {
  failClosed('STAGING_EXPECTED_REF is malformed (expected a 20-character project ref).');
}
if (EXPECTED_REF === PROD_REF) {
  failClosed('STAGING_EXPECTED_REF is the production project ref.');
}
if (!BASE) failClosed('STAGING_SUPABASE_URL is not set.');
if (!KEY) failClosed('STAGING_PUBLISHABLE_KEY is not set.');
if (!PASSWORD) {
  failClosed('STAGING_TEST_PASSWORD is not set (no default password is used).');
}
let parsedUrl;
try {
  parsedUrl = new URL(BASE);
} catch {
  failClosed('STAGING_SUPABASE_URL is not a valid URL.');
}
if (parsedUrl.protocol !== 'https:') failClosed('STAGING_SUPABASE_URL must use https.');
if (parsedUrl.username || parsedUrl.password) {
  failClosed('STAGING_SUPABASE_URL must not contain embedded credentials.');
}
const actualRef = parsedUrl.hostname.split('.')[0];
if (parsedUrl.hostname !== `${EXPECTED_REF}.supabase.co` || actualRef !== EXPECTED_REF) {
  failClosed(
    'STAGING_SUPABASE_URL hostname does not exactly match STAGING_EXPECTED_REF. ' +
    'Verify the staging ref in the Supabase dashboard (Settings → General) and try again.',
  );
}
if (actualRef === PROD_REF) failClosed('STAGING_SUPABASE_URL points at production.');

// --- Test bookkeeping -------------------------------------------------------
const RUN_ID = randomUUID().replace(/-/g, '').slice(0, 12);
const results = [];
function record(name, status, detail) {
  results.push({ name, status, detail: detail ?? '' });
  console.log(`${status} ${name}${detail ? ' — ' + detail : ''}`);
}
function check(cond, msg) { if (!cond) throw new Error(msg); }
async function test(name, fn) {
  try { record(name, 'PASS', await fn()); }
  catch (e) { record(name, 'FAIL', String(e?.message ?? e).slice(0, 300)); }
}

// --- Auth: one token per account, each used only for that account -----------
async function login(email) {
  const res = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const j = await res.json().catch(() => ({}));
  check(j.access_token, `login failed for ${email} (HTTP ${res.status})`);
  return j.access_token;
}
function apiFactory(tok) {
  const H = { apikey: KEY, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' };
  return async (method, urlPath, body) => {
    const res = await fetch(`${BASE}${urlPath}`, {
      method,
      headers: { ...H, Prefer: 'return=representation' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };
}

const ADMIN_ID = '11111111-1111-4111-8111-111111111101';
const STAFF_ONE_ID = '11111111-1111-4111-8111-111111111105'; // authorised author
const STAFF_TWO_ID = '11111111-1111-4111-8111-111111111106'; // unauthorised staff
const tokens = {
  admin: await login('admin@rca.rw'),
  staffOne: await login('staff.one@rca.rw'),
  staffTwo: await login('staff.two@rca.rw'),
};
const adminApi = apiFactory(tokens.admin);
const staffOneApi = apiFactory(tokens.staffOne);
const staffTwoApi = apiFactory(tokens.staffTwo);

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const fixtures = { docIds: [], profileIds: [], storagePaths: [] };

async function makeDoc(api, authorId, authorToken, title) {
  const cats = await api('GET', '/rest/v1/document_categories?is_confidential=eq.true&select=id&limit=1');
  check(cats.json?.[0]?.id, 'no confidential category seeded');
  const categoryId = cats.json[0].id;
  const doc = await api('POST', '/rest/v1/documents', {
    title, category_id: categoryId, source: 'internal', author_id: authorId,
  });
  check(doc.status === 201, `doc insert ${doc.status} ${doc.text.slice(0, 160)}`);
  const docId = doc.json[0].id;
  const storagePath = `${docId}/v1-${RUN_ID}.pdf`;
  // Upload as the author themselves — never with another account's token.
  const up = await fetch(`${BASE}/storage/v1/object/documents/${storagePath}`, {
    method: 'POST',
    headers: { apikey: KEY, Authorization: `Bearer ${authorToken}`, 'Content-Type': 'application/pdf' },
    body: PDF,
  });
  check(up.ok, `storage upload ${up.status} ${(await up.text()).slice(0, 160)}`);
  const ver = await api('POST', '/rest/v1/document_versions', {
    document_id: docId, version: 1, storage_path: storagePath,
    file_name: `v1-${RUN_ID}.pdf`, mime_type: 'application/pdf', file_size_bytes: PDF.length,
    sha256: 'a'.repeat(64), uploaded_by: authorId,
  });
  check(ver.status === 201, `version insert ${ver.status} ${ver.text.slice(0, 160)}`);
  fixtures.docIds.push(docId);
  fixtures.storagePaths.push(storagePath);
  return { docId, versionId: ver.json[0].id, storagePath };
}
async function objectStatus(tok, storagePath) {
  const res = await fetch(`${BASE}/storage/v1/object/documents/${storagePath}`, {
    headers: { apikey: KEY, Authorization: `Bearer ${tok}` },
  });
  return res.status;
}

// T1/T2: storage reads. Admin-authored confidential doc; the unauthorised
// reader is staff.two (a different staff account, not the author).
let adminDoc;
await test('T1-unauthorised-confidential-storage-read', async () => {
  adminDoc = await makeDoc(adminApi, ADMIN_ID, tokens.admin, `TEST-T1-${RUN_ID} Confidential AdminDoc`);
  const staffStatus = await objectStatus(tokens.staffTwo, adminDoc.storagePath);
  check(staffStatus !== 200, `unauthorised staff unexpectedly read confidential object (HTTP ${staffStatus})`);
  const rows = await staffTwoApi('GET', `/rest/v1/documents?id=eq.${adminDoc.docId}&select=id`);
  check((rows.json ?? []).length === 0, 'unauthorised staff can read confidential document row');
  return `unauthorised staff storage read HTTP ${staffStatus}, row hidden`;
});

await test('T2-authorised-confidential-reads', async () => {
  const adminStatus = await objectStatus(tokens.admin, adminDoc.storagePath);
  check(adminStatus === 200, `admin (confidential perm) read failed HTTP ${adminStatus}`);
  const own = await makeDoc(staffOneApi, STAFF_ONE_ID, tokens.staffOne, `TEST-T1-${RUN_ID} Confidential StaffDoc`);
  const ownStatus = await objectStatus(tokens.staffOne, own.storagePath);
  check(ownStatus === 200, `author read own confidential doc failed HTTP ${ownStatus}`);
  return 'admin + author reads OK';
});

// T5/T6: lifecycle guard + draft metadata edits (staff.one's own fixture)
let lifecycleDoc;
await test('T5-illegal-status-jump-rejected', async () => {
  lifecycleDoc = await makeDoc(staffOneApi, STAFF_ONE_ID, tokens.staffOne, `TEST-T1-${RUN_ID} Lifecycle StaffDoc`);
  const jump = await staffOneApi('PATCH', `/rest/v1/documents?id=eq.${lifecycleDoc.docId}`, { status: 'issued' });
  check(jump.status >= 400, `draft->issued unexpectedly succeeded (${jump.status})`);
  return `HTTP ${jump.status}: ${jump.text.slice(0, 140)}`;
});

await test('T6-draft-metadata-edit-allowed', async () => {
  const upd = await staffOneApi('PATCH', `/rest/v1/documents?id=eq.${lifecycleDoc.docId}`, {
    title: `TEST-T1-${RUN_ID} Lifecycle StaffDoc Renamed`,
  });
  check(upd.status === 200, `metadata patch failed ${upd.status} ${upd.text.slice(0, 140)}`);
  return 'same-status metadata edit OK';
});

// T3/T4: forged signature insertion + duplicate attempt (as staff.one)
await test('T3-forged-signature-insert-denied', async () => {
  const prof = await staffOneApi('POST', '/rest/v1/staff_signature_profiles', {
    profile_id: STAFF_ONE_ID, display_name: 'Staff One', official_position: 'Tester',
    signature_path: `${STAFF_ONE_ID}/smoke-${RUN_ID}.png`, mime_type: 'image/png', file_size_bytes: 1024,
  });
  check(prof.status === 201, `fixture profile insert failed ${prof.status} ${prof.text.slice(0, 160)}`);
  const profileId = prof.json[0].id;
  fixtures.profileIds.push(profileId);
  const body = {
    document_id: adminDoc.docId, version_id: adminDoc.versionId, signer_id: STAFF_ONE_ID,
    signature_profile_id: profileId, signer_name: 'Staff One', signer_position: 'Tester', method: 'visual',
  };
  const forged = await staffOneApi('POST', '/rest/v1/document_signatures', { ...body, document_hash: 'b'.repeat(64) });
  check(forged.status >= 400, `forged signature insert unexpectedly succeeded (${forged.status})`);
  const forged2 = await staffOneApi('POST', '/rest/v1/document_signatures', { ...body, document_hash: 'c'.repeat(64) });
  check(forged2.status >= 400, `duplicate forged insert unexpectedly succeeded (${forged2.status})`);
  return `both attempts denied (HTTP ${forged.status}/${forged2.status})`;
});

record('T7-sequential-signing', 'SKIP-APP-REQUIRED', 'needs staging app + its server-side service key + configured workflow + verified signer profile (see README)');
record('T8-parallel-signing', 'SKIP-APP-REQUIRED', 'needs staging app + its server-side service key + parallel workflow config (see README)');
record('T9-issue-prerequisites', 'SKIP-APP-REQUIRED', 'full issue flow needs the staging app; DB-level transition prerequisites are covered by T5');
record('T10-signed-version-immutability', 'SKIP-SQL-FIXTURE', 'needs a signature row seeded via SQL editor/staging psql, then REST update/delete must fail (see README)');

// Cleanup: ONLY ids/paths created and tracked by this run, addressed by
// exact id/path filters. Failures are reported as retained artifacts —
// nothing is deleted that cannot be proven to belong to this run.
const retained = [];
for (const profileId of fixtures.profileIds) {
  const res = await staffOneApi('DELETE', `/rest/v1/staff_signature_profiles?id=eq.${profileId}`);
  if (res.status >= 400) retained.push(`staff_signature_profiles/${profileId} (HTTP ${res.status})`);
}
for (const storagePath of fixtures.storagePaths) {
  const res = await fetch(`${BASE}/storage/v1/object/documents/${storagePath}`, {
    method: 'DELETE',
    headers: { apikey: KEY, Authorization: `Bearer ${tokens.admin}` },
  });
  if (!res.ok) retained.push(`storage documents/${storagePath} (HTTP ${res.status})`);
}
for (const docId of fixtures.docIds) {
  const res = await adminApi('DELETE', `/rest/v1/documents?id=eq.${docId}`);
  if (res.status >= 400) retained.push(`documents/${docId} (HTTP ${res.status})`);
}
if (retained.length > 0) {
  console.log(`RETAINED (cleanup incomplete, safe to delete manually by id): ${retained.join('; ')}`);
} else {
  console.log('CLEANUP complete: all records/objects created by this run were removed.');
}

const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
const skipped = results.filter((r) => r.status.startsWith('SKIP')).length;
console.log(`\nSUMMARY run=${RUN_ID} pass=${pass} fail=${fail} skipped=${skipped} total=${results.length}`);
for (const r of results) if (r.status !== 'PASS') console.log(`${r.status} ${r.name} — ${r.detail}`);
