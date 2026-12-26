/**
 * Tier 1 REST-level security tests (run against STAGING only).
 *
 * Required environment (set these in your shell / staging CI secrets —
 * never commit them, never paste them into chat):
 *   STAGING_EXPECTED_REF       exact staging project ref (20 chars).
 *   STAGING_SUPABASE_URL       must be EXACTLY
 *                              https://<STAGING_EXPECTED_REF>.supabase.co
 *                              (no port, path, query, fragment or trailing slash).
 *   STAGING_PUBLISHABLE_KEY    staging publishable (anon-equivalent) key.
 *   STAGING_TEST_PASSWORD      password for the seeded staging test accounts.
 *                              No default: supply the value your staging seed
 *                              used, via the environment only.
 *
 * Exit codes: 0 = all executed tests passed (skips excluded), 1 = at least
 * one FAIL or a cleanup failure, 2 = fail-closed configuration error (no
 * HTTP request was made).
 *
 * Safety model (fail closed, before any HTTP request):
 *   - STAGING_EXPECTED_REF is required, well-formed, and not the production ref.
 *   - STAGING_SUPABASE_URL must match https://<expected-ref>.supabase.co
 *     byte-for-byte, so an arbitrary non-production URL is never accepted.
 *   - Tokens and passwords are never printed.
 *   - This script never uses a service-role key. Every call uses the token of
 *     the account on whose behalf it acts (admin / authorised staff /
 *     unauthorised staff kept distinct). Service-role credentials belong only
 *     to the staging app server environment (manual checklist).
 *
 * Negative assertions are strict (see expectDenied): HTTP 401 (authentication
 * failure), 5xx and unrelated 404s NEVER count as authorisation proof.
 * Expected denials per test:
 *   T1 storage read by unauthorised staff: 403, or 404 (Supabase Storage hides
 *      objects the SELECT policy denies). Object existence is first proven by
 *      an authorised 200 read, so a 404 here proves hiding, not absence.
 *   T1 document row visibility: 200 with zero rows (RLS filtering).
 *   T3 forged signature INSERT: 403 (PostgREST/RLS, pg code 42501 when present).
 *   T5 illegal status jump: 400 with pg code P0001 (guard trigger), or 403.
 *
 * Fixtures & cleanup: every created record carries this run's RUN_ID and is
 * tracked immediately after its creation succeeds. Cleanup runs from a
 * `finally` block (ordinary exceptions included) and deletes ONLY tracked
 * ids/paths, in FK-safe order (profile → storage objects → documents, whose
 * versions cascade). LIMITATION: `finally` cannot run after forced process
 * termination (SIGKILL) or machine shutdown — in that case, find retained
 * fixtures by their `TEST-T1-<RUN_ID>` titles / `<RUN_ID>` paths and delete
 * them manually. Cleanup failures are reported as RETAINED and fail the run.
 *
 * Requires the staging DB to have migrations applied and seeded demo users
 * (admin@rca.rw, staff.one@rca.rw, staff.two@rca.rw). Run BEFORE 00014 to
 * record vulnerable behaviour and AFTER to see it closed (pre-00014 runs are
 * EXPECTED to FAIL — that failure is the finding). Signing/issuance flows are
 * SKIP-APP-REQUIRED — see README manual checklist.
 */
import { randomUUID } from 'node:crypto';

const PROD_REF = 'dobzgerjknypvdhotcgk';
const BASE = process.env.STAGING_SUPABASE_URL;
const KEY = process.env.STAGING_PUBLISHABLE_KEY;
const PASSWORD = process.env.STAGING_TEST_PASSWORD;
const EXPECTED_REF = process.env.STAGING_EXPECTED_REF;
const REQUEST_TIMEOUT_MS = 15_000;
const CLEANUP_TIMEOUT_MS = 20_000;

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
if (parsedUrl.port) failClosed('STAGING_SUPABASE_URL must not contain a port.');
if (parsedUrl.pathname !== '/' || parsedUrl.search || parsedUrl.hash) {
  failClosed('STAGING_SUPABASE_URL must not contain a path, query string or fragment.');
}
const actualRef = parsedUrl.hostname.split('.')[0];
if (parsedUrl.hostname !== `${EXPECTED_REF}.supabase.co` || actualRef !== EXPECTED_REF) {
  failClosed(
    'STAGING_SUPABASE_URL hostname does not exactly match STAGING_EXPECTED_REF. ' +
    'Verify the staging ref in the Supabase dashboard (Settings → General) and try again.',
  );
}
if (actualRef === PROD_REF) failClosed('STAGING_SUPABASE_URL points at production.');
// Strongest form: the raw value must be exactly the expected origin — this
// rejects trailing slashes, explicit default ports, uppercase hosts, and any
// other normalisation the URL parser would otherwise silently accept.
if (BASE !== `https://${EXPECTED_REF}.supabase.co`) {
  failClosed(
    'STAGING_SUPABASE_URL must be exactly https://<STAGING_EXPECTED_REF>.supabase.co ' +
    '(no port, path, query, fragment or trailing slash).',
  );
}

// --- HTTP helper with timeout ----------------------------------------------
async function fetchTimeout(url, opts = {}, ms = REQUEST_TIMEOUT_MS) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
}
function isTimeoutError(e) {
  return e?.name === 'TimeoutError' || e?.name === 'AbortError';
}
function describeError(e) {
  const msg = String(e?.message ?? e);
  return isTimeoutError(e) ? `TIMEOUT after timeout: ${msg}` : msg;
}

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
  catch (e) { record(name, 'FAIL', describeError(e).slice(0, 300)); }
}

/**
 * Strict negative assertion: only the documented denial statuses pass.
 * 401 (authentication), 5xx and anything else are FAILURES, never proof of
 * authorisation enforcement.
 */
function expectDenied(res, allowedStatuses, what) {
  if (res.status === 401) {
    throw new Error(`${what}: HTTP 401 (authentication failure) is not authorisation proof`);
  }
  check(
    allowedStatuses.includes(res.status),
    `${what}: expected HTTP ${allowedStatuses.join(' or ')}, got HTTP ${res.status}: ${res.text?.slice(0, 160)}`,
  );
}

// --- Auth: one token per account, each used only for that account -----------
async function login(email) {
  const res = await fetchTimeout(`${BASE}/auth/v1/token?grant_type=password`, {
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
    const res = await fetchTimeout(`${BASE}${urlPath}`, {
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
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const fixtures = { docIds: [], profileIds: [], storagePaths: [] };

async function cleanupFixtures(adminApi, staffOneApi, adminToken) {
  const retained = [];
  if (!adminApi || !staffOneApi) return retained; // setup failed before any fixture could exist
  for (const profileId of fixtures.profileIds) {
    try {
      const res = await staffOneApi('DELETE', `/rest/v1/staff_signature_profiles?id=eq.${profileId}`);
      if (res.status >= 400) retained.push(`staff_signature_profiles/${profileId} (HTTP ${res.status})`);
    } catch (e) {
      retained.push(`staff_signature_profiles/${profileId} (${describeError(e)})`);
    }
  }
  for (const storagePath of fixtures.storagePaths) {
    try {
      const res = await fetchTimeout(`${BASE}/storage/v1/object/documents/${storagePath}`, {
        method: 'DELETE',
        headers: { apikey: KEY, Authorization: `Bearer ${adminToken}` },
      }, CLEANUP_TIMEOUT_MS);
      if (!res.ok) retained.push(`storage documents/${storagePath} (HTTP ${res.status})`);
    } catch (e) {
      retained.push(`storage documents/${storagePath} (${describeError(e)})`);
    }
  }
  for (const docId of fixtures.docIds) {
    try {
      const res = await adminApi('DELETE', `/rest/v1/documents?id=eq.${docId}`);
      if (res.status >= 400) retained.push(`documents/${docId} (HTTP ${res.status})`);
    } catch (e) {
      retained.push(`documents/${docId} (${describeError(e)})`);
    }
  }
  return retained;
}

let retained = [];
let adminApi = null;
let staffOneApi = null;
let adminToken = null;

try {
  const tokens = {
    admin: await login('admin@rca.rw'),
    staffOne: await login('staff.one@rca.rw'),
    staffTwo: await login('staff.two@rca.rw'),
  };
  adminToken = tokens.admin;
  adminApi = apiFactory(tokens.admin);
  const staffOneTok = tokens.staffOne;
  const staffTwoTok = tokens.staffTwo;
  staffOneApi = apiFactory(staffOneTok);
  const staffTwoApi = apiFactory(staffTwoTok);

  async function makeDoc(api, authorId, authorToken, title) {
    const cats = await api('GET', '/rest/v1/document_categories?is_confidential=eq.true&select=id&limit=1');
    check(cats.json?.[0]?.id, 'no confidential category seeded');
    const categoryId = cats.json[0].id;
    const doc = await api('POST', '/rest/v1/documents', {
      title, category_id: categoryId, source: 'internal', author_id: authorId,
    });
    check(doc.status === 201, `doc insert ${doc.status} ${doc.text.slice(0, 160)}`);
    const docId = doc.json[0].id;
    fixtures.docIds.push(docId); // track immediately — partial failures still clean up
    const storagePath = `${docId}/v1-${RUN_ID}.pdf`;
    // Upload as the author themselves — never with another account's token.
    const up = await fetchTimeout(`${BASE}/storage/v1/object/documents/${storagePath}`, {
      method: 'POST',
      headers: { apikey: KEY, Authorization: `Bearer ${authorToken}`, 'Content-Type': 'application/pdf' },
      body: PDF,
    });
    check(up.ok, `storage upload ${up.status} ${(await up.text()).slice(0, 160)}`);
    fixtures.storagePaths.push(storagePath);
    const ver = await api('POST', '/rest/v1/document_versions', {
      document_id: docId, version: 1, storage_path: storagePath,
      file_name: `v1-${RUN_ID}.pdf`, mime_type: 'application/pdf', file_size_bytes: PDF.length,
      sha256: 'a'.repeat(64), uploaded_by: authorId,
    });
    check(ver.status === 201, `version insert ${ver.status} ${ver.text.slice(0, 160)}`);
    return { docId, versionId: ver.json[0].id, storagePath };
  }
  async function objectStatus(tok, storagePath) {
    const res = await fetchTimeout(`${BASE}/storage/v1/object/documents/${storagePath}`, {
      headers: { apikey: KEY, Authorization: `Bearer ${tok}` },
    });
    return res.status;
  }

  // T1/T2: storage reads. Admin-authored confidential doc; unauthorised
  // reader is staff.two. Existence is proven by the authorised read FIRST,
  // so a 403/404 for staff.two proves hiding/denial — not a missing object.
  let adminDoc;
  await test('T1-unauthorised-confidential-storage-read', async () => {
    adminDoc = await makeDoc(adminApi, ADMIN_ID, tokens.admin, `TEST-T1-${RUN_ID} Confidential AdminDoc`);
    const adminStatus = await objectStatus(tokens.admin, adminDoc.storagePath);
    check(adminStatus === 200, `precondition failed: admin cannot read own object (HTTP ${adminStatus})`);
    const staffStatus = await objectStatus(staffTwoTok, adminDoc.storagePath);
    expectDenied({ status: staffStatus, text: '' }, [403, 404], 'unauthorised storage read');
    const rows = await staffTwoApi('GET', `/rest/v1/documents?id=eq.${adminDoc.docId}&select=id`);
    check(rows.status === 200, `document row probe HTTP ${rows.status}`);
    check((rows.json ?? []).length === 0, 'unauthorised staff can read confidential document row');
    return `object exists (admin 200); unauthorised read HTTP ${staffStatus}, row hidden`;
  });

  await test('T2-authorised-confidential-reads', async () => {
    check(adminDoc, 'depends on T1 fixture');
    const adminStatus = await objectStatus(tokens.admin, adminDoc.storagePath);
    check(adminStatus === 200, `admin (confidential perm) read failed HTTP ${adminStatus}`);
    const own = await makeDoc(staffOneApi, STAFF_ONE_ID, staffOneTok, `TEST-T1-${RUN_ID} Confidential StaffDoc`);
    const ownStatus = await objectStatus(staffOneTok, own.storagePath);
    check(ownStatus === 200, `author read own confidential doc failed HTTP ${ownStatus}`);
    return 'admin + author reads OK';
  });

  // T5/T6: lifecycle guard + draft metadata edits (staff.one's own fixture)
  let lifecycleDoc;
  await test('T5-illegal-status-jump-rejected', async () => {
    lifecycleDoc = await makeDoc(staffOneApi, STAFF_ONE_ID, staffOneTok, `TEST-T1-${RUN_ID} Lifecycle StaffDoc`);
    const jump = await staffOneApi('PATCH', `/rest/v1/documents?id=eq.${lifecycleDoc.docId}`, { status: 'issued' });
    // Expected: 400/P0001 from guard_document_transition, or 403 RLS — never 401/5xx.
    expectDenied(jump, [400, 403], 'draft->issued jump');
    if (jump.status === 400) {
      const code = jump.json?.code;
      const msg = jump.json?.message ?? jump.text ?? '';
      check(
        code === 'P0001' || /transition|cannot/i.test(msg),
        `draft->issued 400 without guard-trigger evidence (code=${code ?? 'none'}): ${msg.slice(0, 140)}`,
      );
    }
    return `HTTP ${jump.status} (guard/RLS denial)`;
  });

  await test('T6-draft-metadata-edit-allowed', async () => {
    check(lifecycleDoc, 'depends on T5 fixture');
    const upd = await staffOneApi('PATCH', `/rest/v1/documents?id=eq.${lifecycleDoc.docId}`, {
      title: `TEST-T1-${RUN_ID} Lifecycle StaffDoc Renamed`,
    });
    check(upd.status === 200, `metadata patch failed ${upd.status} ${upd.text.slice(0, 140)}`);
    return 'same-status metadata edit OK';
  });

  // T3/T4: forged signature insertion + duplicate attempt (as staff.one).
  // Expected denial: HTTP 403 RLS (pg 42501 when the error body carries a code).
  await test('T3-forged-signature-insert-denied', async () => {
    check(adminDoc, 'depends on T1 fixture');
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
    for (const hash of ['b'.repeat(64), 'c'.repeat(64)]) {
      const forged = await staffOneApi('POST', '/rest/v1/document_signatures', { ...body, document_hash: hash });
      expectDenied(forged, [403], 'forged signature insert');
      if (forged.json?.code) {
        check(forged.json.code === '42501', `forged signature insert: unexpected pg code ${forged.json.code}`);
      }
    }
    return 'both attempts denied with HTTP 403 (RLS)';
  });

  record('T7-sequential-signing', 'SKIP-APP-REQUIRED', 'needs staging app + its server-side service key + configured workflow + verified signer profile (see README)');
  record('T8-parallel-signing', 'SKIP-APP-REQUIRED', 'needs staging app + its server-side service key + parallel workflow config (see README)');
  record('T9-issue-prerequisites', 'SKIP-APP-REQUIRED', 'full issue flow needs the staging app; DB-level transition prerequisites are covered by T5');
  record('T10-signed-version-immutability', 'SKIP-SQL-FIXTURE', 'needs a signature row seeded via SQL editor/staging psql, then REST update/delete must fail (see README)');
} catch (e) {
  // Ordinary setup failure (e.g. login/timeout): record it, then finally{} cleans up.
  record('setup', 'FAIL', describeError(e).slice(0, 300));
} finally {
  // Cleanup: ONLY ids/paths created and tracked by this run, exact-match
  // filters, FK-safe order. `finally` does NOT survive SIGKILL/shutdown —
  // see header limitation.
  try {
    retained = await cleanupFixtures(adminApi, staffOneApi, adminToken);
  } catch (e) {
    retained.push(`cleanup itself failed (${describeError(e)})`);
  }
  if (retained.length > 0) {
    console.log(`RETAINED (cleanup incomplete, safe to delete manually by id): ${retained.join('; ')}`);
  } else {
    console.log('CLEANUP complete: all records/objects created by this run were removed (or none were created).');
  }
}

const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
const skipped = results.filter((r) => r.status.startsWith('SKIP')).length;
console.log(`\nSUMMARY run=${RUN_ID} pass=${pass} fail=${fail} skipped=${skipped} total=${results.length} retained=${retained.length}`);
for (const r of results) if (r.status !== 'PASS') console.log(`${r.status} ${r.name} — ${r.detail}`);
// Exit codes: 1 on any FAIL or retained fixture; skips never fail the run.
process.exit(fail > 0 || retained.length > 0 ? 1 : 0);
