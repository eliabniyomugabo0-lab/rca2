import { chromium } from '@playwright/test';

const BASE = 'http://localhost:3100';
const SB = 'https://dobzgerjknypvdhotcgk.supabase.co';
const KEY = 'sb_publishable_lK_L_lfAD4KxLNJor8Bvrg_KJnEpUGF';

const loginRes = await fetch(`${SB}/auth/v1/token?grant_type=password`, {
  method: 'POST',
  headers: { apikey: KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'admin@rca.rw', password: 'RcaDemo!2026' }),
});
const { access_token: tok } = await loginRes.json();
async function firstId(table) {
  const r = await fetch(`${SB}/rest/v1/${table}?select=id&limit=1`, {
    headers: { apikey: KEY, Authorization: `Bearer ${tok}` },
  });
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) && rows[0] ? rows[0].id : null;
}
const staffId = await firstId('profiles');
const taskId = await firstId('tasks');
const deptId = await firstId('departments');
const itemId = await firstId('inventory_items');
const maintId = await firstId('maintenance_requests');

const ROUTES = [
  '/', '/dashboard', '/staff', '/departments', '/tasks', '/inventory', '/inventory/requests',
  '/facilities', '/maintenance', '/events', '/announcements', '/notifications', '/communication',
  '/documents', '/approvals', '/vacancies', '/connect', '/search', '/reports',
  '/settings', '/settings/audit', '/settings/notifications', '/settings/signatures',
  '/settings/documents/templates', '/settings/documents/workflows', '/settings/documents/verifications',
  '/settings/documents/authority', '/documents/new',
  ...(staffId ? [`/staff/${staffId}`] : []),
  ...(taskId ? [`/tasks/${taskId}`] : []),
  ...(deptId ? [`/departments/${deptId}`] : []),
  ...(itemId ? [`/inventory/${itemId}`] : []),
  ...(maintId ? [`/maintenance/${maintId}`] : []),
];

const VIEWPORTS = [
  { name: 'mobile375', width: 375, height: 812 },
  { name: 'tablet768', width: 768, height: 1024 },
  { name: 'desktop1280', width: 1280, height: 900 },
];

const browser = await chromium.launch();

// Login once in a temp context, harvest cookies for reuse.
const seedCtx = await browser.newContext({ viewport: VIEWPORTS[2] });
const seedPage = await seedCtx.newPage();
await seedPage.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await seedPage.locator('input[type="email"]').first().fill('admin@rca.rw');
await seedPage.locator('input[type="password"]').first().fill('RcaDemo!2026');
await seedPage.locator('button[type="submit"]').first().click();
await seedPage.waitForURL('**/dashboard', { timeout: 30000 });
const cookies = await seedCtx.cookies();
await seedCtx.close();
console.log(`LOGIN OK cookies=${cookies.length} routes=${ROUTES.length}`);

const OVERFLOW_JS = () => {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const seen = new Set();
  document.querySelectorAll('body *').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.right <= vw + 2) return;
    const desc = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : '');
    if (seen.has(desc)) return;
    seen.add(desc);
    out.push({ desc: desc.slice(0, 110), right: Math.round(r.right), width: Math.round(r.width) });
  });
  out.sort((a, b) => b.right - a.right);
  return { vw, sw: document.documentElement.scrollWidth, offenders: out.slice(0, 4) };
};

let failures = 0;
for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: vp });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  for (const route of ROUTES) {
    try {
      await page.goto(`${BASE}${route}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(1300);
      const res = await page.evaluate(OVERFLOW_JS);
      const pageHOverflow = res.sw > res.vw + 2;
      if (pageHOverflow || res.offenders.length > 0) {
        failures++;
        console.log(`OVERFLOW ${route} @${vp.name} (vw=${res.vw} sw=${res.sw}): ${res.offenders.map((o) => `${o.desc} right=${o.right} w=${o.width}`).join(' | ') || 'page-level scrollWidth only'}`);
      }
    } catch (e) {
      console.log(`NAVFAIL ${route} @${vp.name}: ${String(e).slice(0, 120)}`);
    }
  }
  await ctx.close();
  console.log(`--- ${vp.name} done ---`);
}
console.log(`DONE failures=${failures}`);
await browser.close();
