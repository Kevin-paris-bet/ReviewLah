// Renders every page of the app against the local Supabase stand-in (real SQL, demo data) and
// checks that each one answers correctly for the right person: owner, second customer, new login,
// admin, visitor. Catches broken pages and broken access rules before a deployment.
//
//   npm run smoke:app            (builds, then checks)
//   npm run smoke:app -- --keep  (leaves the app running on http://localhost:3998 for manual checks)
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { startDevSupabase, seedDemo, devSessionCookie, DEV_URL, ANON_KEY, SERVICE_KEY } from './dev-supabase.mjs';
import { asService, rpc } from './lib/pg.mjs';

const NEXT_BIN = 'node_modules/next/dist/bin/next';
const PORT = 3998;
const BASE = `http://localhost:${PORT}`;
const KEEP = process.argv.includes('--keep');
const SKIP_BUILD = process.argv.includes('--no-build');

const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: DEV_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: ANON_KEY,
  SUPABASE_SECRET_KEY: SERVICE_KEY,
  NEXT_PUBLIC_SITE_URL: BASE,
  NEXT_PUBLIC_GO_URL: 'https://go.reviewlah.my',
  CRON_SECRET: 'dev-cron',
  SUPPORT_EMAIL: 'hello@reviewlah.my',
  SUPPORT_WHATSAPP: '+60 11-1234 5678',
  NEXT_TELEMETRY_DISABLED: '1',
  PAYMENT_PROVIDER: 'stripe',
  STRIPE_SECRET_KEY: 'sk_test_dev',
  STRIPE_WEBHOOK_SECRET: 'dev-webhook-secret',
  STRIPE_PRICE_MONTHLY: 'price_dev_month',
  STRIPE_PRICE_YEARLY: 'price_dev_year',
  STRIPE_API_URL: 'http://127.0.0.1:3997',
};

let app;
let failures = 0;
const check = (label, ok, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${detail ? ` — ${detail}` : ''}`);
};

async function get(path, user, init = {}) {
  const headers = { ...(init.headers || {}) };
  if (user) {
    const cookie = devSessionCookie(user);
    headers.cookie = `${cookie.name}=${cookie.value}`;
  }
  const response = await fetch(`${BASE}${path}`, { redirect: 'manual', ...init, headers });
  const text = await response.text();
  return { status: response.status, location: response.headers.get('location'), type: response.headers.get('content-type') || '', disposition: response.headers.get('content-disposition') || '', text };
}

async function page(label, path, user, expects = [], rejects = []) {
  const r = await get(path, user);
  const missing = expects.filter((e) => !r.text.includes(e));
  const present = ['Application error', 'Internal Server Error', ...rejects].filter((e) => r.text.includes(e));
  check(`${label} (${path})`, r.status === 200 && missing.length === 0 && present.length === 0,
    r.status !== 200 ? `status ${r.status}${r.location ? ` → ${r.location}` : ''}` : [missing.length ? `missing: ${missing.join(' | ')}` : '', present.length ? `unexpected: ${present.join(' | ')}` : ''].filter(Boolean).join('; '));
  return r;
}

// A tiny stand-in for the Stripe API: records the calls and answers what the order flow needs.
const stripeCalls = [];
let smokeSubStatus = 'trialing';
function startFakeStripe() {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const params = new URLSearchParams(raw);
      stripeCalls.push({ method: req.method, path: req.url, params });
      const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      const now = Math.floor(Date.now() / 1000);
      if (req.method === 'POST' && req.url === '/v1/checkout/sessions') {
        const id = `cs_smoke_${stripeCalls.length}`;
        return send(200, { id, url: `https://checkout.stripe.com/c/pay/${id}`, customer: null });
      }
      // The saved Pro prices still carry an older amount: the checkout must charge the amount of the site.
      if (req.url.startsWith('/v1/prices/')) {
        const year = req.url.includes('year');
        return send(200, { id: req.url.split('/').pop(), active: true, unit_amount: year ? 29000 : 2900, currency: 'myr', recurring: { interval: year ? 'year' : 'month' }, product: 'prod_smoke' });
      }
      if (req.url.startsWith('/v1/subscriptions/sub_smoke_order')) {
        if (params.get('trial_end') === 'now') smokeSubStatus = 'active';
        return send(200, { id: 'sub_smoke_order', object: 'subscription', status: smokeSubStatus, customer: 'cus_smoke_order', cancel_at_period_end: false,
          items: { data: [{ current_period_start: now, current_period_end: now + 30 * 86400, price: { recurring: { interval: 'month' } } }] }, metadata: {} });
      }
      // Stand-in for the Claude API (review topics and reply drafts).
      if (req.method === 'POST' && req.url === '/v1/messages') {
        let body = {};
        try { body = JSON.parse(raw); } catch { /* empty */ }
        const themes = String(body.system || '').includes('list what customers mention most');
        const text = themes
          ? '{"liked":[{"topic":"Kopi","reviews":[1,2]},{"topic":"Friendly staff","reviews":[3,4]}],"issues":[{"topic":"Waiting time","reviews":[2,5]},{"topic":"Parking","reviews":[5]}]}'
          : 'Thank you for your visit. We are glad you enjoyed it.';
        return send(200, { model: 'claude-test', content: [{ type: 'text', text }] });
      }
      return send(404, { error: { message: 'not found', code: 'resource_missing' } });
    });
  });
  return new Promise((resolve) => server.listen(3997, '127.0.0.1', () => resolve(server)));
}

async function main() {
  const fakeStripe = await startFakeStripe();
  if (!SKIP_BUILD) {
    console.log('Building the app against the local Supabase stand-in…');
    const build = spawnSync(process.execPath, [NEXT_BIN, 'build'], { env, encoding: 'utf8' });
    if (build.status !== 0) throw new Error(`Build failed:\n${build.stdout}\n${build.stderr}`);
  }
  const supabase = await startDevSupabase();
  const demo = await seedDemo(supabase.db);
  app = spawn(process.execPath, [NEXT_BIN, 'start', '-p', String(PORT)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  app.stderr.on('data', (chunk) => { stderr += chunk; });
  for (let i = 0; i < 60; i += 1) {
    try { await fetch(`${BASE}/login`, { signal: AbortSignal.timeout(1000) }); break; } catch { await sleep(500); }
  }
  const { owner, other, newcomer, admin, bangsar, ttdi, salon } = demo;

  const checks = (await import('./app-smoke-checks.mjs')).default;
  await checks({ page, get, check, demo, supabase, owner, other, newcomer, admin, bangsar, ttdi, salon, BASE, env, stripeCalls });

  // Same build, restarted with the Google features switched on.
  if (!KEEP || process.env.SMOKE_GBP) {
    app.kill('SIGKILL');
    await sleep(500);
    const gbpEnv = {
      ...env, GBP_ENABLED: 'true', GOOGLE_CLIENT_ID: 'dev.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'dev-google-secret',
      TOKEN_ENCRYPTION_KEY: 'a'.repeat(64), GOOGLE_PUBSUB_SERVICE_ACCOUNT: 'push@dev.iam.gserviceaccount.com', ANTHROPIC_API_KEY: 'dev-anthropic', ANTHROPIC_API_URL: 'http://127.0.0.1:3997',
    };
    app = spawn(process.execPath, [NEXT_BIN, 'start', '-p', String(PORT)], { env: gbpEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stderr.on('data', (chunk) => { stderr += chunk; });
    for (let i = 0; i < 60; i += 1) {
      try { await fetch(`${BASE}/login`, { signal: AbortSignal.timeout(1000) }); break; } catch { await sleep(500); }
    }
    const googleChecks = (await import('./app-smoke-checks.mjs')).google;
    await googleChecks({ page, get, check, supabase, owner, other, newcomer, admin, bangsar, ttdi, salon, BASE, env: gbpEnv });
  }

  if (stderr.trim()) console.log(`\nServer errors logged:\n${stderr.trim().split('\n').slice(0, 30).join('\n')}`);
  if (KEEP) {
    console.log(`\nApp left running on ${BASE}. Cookies:`);
    // A customer whose plate was just ordered (paid, not shipped yet), to look at the order card.
    const fresh = (await supabase.db.query("insert into auth.users (email) values ('roti@example.my') returning id, email")).rows[0];
    const freshOrder = (await supabase.db.query(`insert into public.orders (plan, quantity, email, contact_name, phone, business_name, business_address, review_url, shipping)
      values ('month', 2, 'roti@example.my', 'Nurul', '+60 12-555 0000', 'Roti Canai Corner', '8 Jalan Alor, 50200 Kuala Lumpur, W.P. Kuala Lumpur',
      'https://www.google.com/maps/search/?api=1&query=Roti%20Canai%20Corner', $1) returning id`,
    [JSON.stringify({ name: 'Nurul', address: { line1: '8 Jalan Alor', postal_code: '50200', city: 'Kuala Lumpur', state: 'W.P. Kuala Lumpur', country: 'MY' } })])).rows[0];
    const done = await asService(supabase.db, (tx) => rpc(tx, 'order_fulfill', { p_order_id: freshOrder.id, p_checkout_id: 'cs_keep', p_customer_id: 'cus_keep', p_subscription_id: 'sub_keep',
      p_payment_id: 'in_keep', p_amount_cents: 15800, p_currency: 'myr', p_shipping: null, p_phone: null }));
    await supabase.db.query("insert into public.subscriptions (business_id, status, provider, provider_subscription_id, billing_interval, current_period_end) values ($1, 'trialing', 'stripe', 'sub_keep', 'month', now() + interval '14 days')", [done.business_id]);
    const cookies = {};
    for (const [name, user] of Object.entries({ owner, admin, other, newcomer, fresh })) {
      const c = devSessionCookie(user);
      cookies[name] = c;
      console.log(`  ${name}: ${c.name}=${c.value}`);
    }
    const ids = { bangsar: bangsar.business_id, ttdi: ttdi.business_id, salon: salon.business_id, company: bangsar.company_id, freshCompany: done.company_id };
    writeFileSync(process.env.SMOKE_STATE || '/tmp/reviewlah-dev.json', JSON.stringify({ base: BASE, cookies, ids }, null, 2));
    await new Promise(() => {});
  }
  await supabase.close();
  fakeStripe.close();
}

main()
  .catch((error) => { failures += 1; console.error(error); })
  .finally(() => {
    if (app && !KEEP) app.kill('SIGKILL');
    console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
    process.exit(failures ? 1 : 0);
  });
