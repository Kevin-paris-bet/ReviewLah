// The checks run by scripts/app-smoke.mjs. One block per area of the app.
import { createHmac } from 'node:crypto';
import { devSessionCookie } from './dev-supabase.mjs';

export default async function checks({ page, get, check, supabase, owner, other, newcomer, admin, bangsar, ttdi, salon, BASE, env, stripeCalls = [] }) {
  // Visitors
  let r = await get('/dashboard');
  check('a visitor is sent to the login page', r.status === 307 && r.location === '/login', `${r.status} ${r.location}`);
  await page('login page', '/login', null, ['Send me a login link']);

  // Basic dashboard
  await page('overview: owner sees both locations', '/dashboard', owner,
    ['Your business, at a glance.', 'Good ', 'Aisha', 'Total scans, all time, all locations', 'Kopi Corner Bangsar', 'Kopi Corner TTDI', 'It does not prove that a review was posted',
      'To do', 'Last 30 days', 'Plate scans', 'Scans by plate, last 30 days', 'Counter', 'View analytics'], ['Salon Seri', 'Since your plate']);
  await page('overview: second customer sees only their location', '/dashboard', other, ['Salon Seri Mont Kiara'], ['Kopi Corner']);
  await page('overview: a login with no plate gets a clear explanation', '/dashboard', newcomer, ['No plate is linked to this email yet']);
  await page('location page', `/dashboard/locations/${bangsar.business_id}`, owner, ['Google review link', 'Change the link', 'Counter', 'go.reviewlah.my']);
  r = await get(`/dashboard/locations/${bangsar.business_id}`, other);
  check('another customer cannot open my location', r.status === 404, `status ${r.status}`);
  await page('account page', '/dashboard/account', owner, ['Aisha Rahman', 'Login email', 'aisha@kopicorner.my']);
  await page('help page', '/dashboard/help', owner, ['Contact support', 'What exactly is a scan?', 'WhatsApp us']);

  // Pro dashboard
  await page('analytics: 30 days by day', `/dashboard/analytics?location=${bangsar.business_id}`, owner,
    ['Scans per day', 'NFC taps and QR scans', 'How customers open your review page', 'Busiest hours', 'Busiest days of the week', 'Plates, last 30 days', 'What to do this week',
      'is your busiest day', 'Export CSV', 'View as table', 'NFC taps', 'QR scans'], ['Scans and new reviews, week by week']);
  await page('analytics: 90 days by week', `/dashboard/analytics?location=${bangsar.business_id}&days=90`, owner, ['Scans per week']);
  await page('analytics: by month', `/dashboard/analytics?location=${bangsar.business_id}&days=7&by=month`, owner, ['Scans per month, last 12 months']);
  await page('analytics: one plate', `/dashboard/analytics?location=${bangsar.business_id}&plate=${bangsar.plates[1].id}`, owner, ['Table 4']);
  await page('analytics: a Basic location shows the total and what Pro adds, no figures', `/dashboard/analytics?location=${ttdi.business_id}`, owner,
    ['Total scans, all time', 'OPTIONAL PRO'], ['Busiest hours']);
  await page('analytics: Basic customer', '/dashboard/analytics', other, ['OPTIONAL PRO'], ['Busiest hours']);
  await page('compare', '/dashboard/compare?days=30', owner, ['Locations', 'Plates', 'Kopi Corner Bangsar', 'Add Pro to compare', 'Terrace']);
  await page('compare: Basic customer', '/dashboard/compare', other, ['OPTIONAL PRO']);
  await page('links editor', `/dashboard/links?location=${bangsar.business_id}`, owner, ['Your page address', 'Save links page', '/l/kopi-corner-bangsar-']);
  await page('links: Basic location', `/dashboard/links?location=${ttdi.business_id}`, owner, ['OPTIONAL PRO'], ['Save links page']);

  const slugOf = async (id) => (await supabase.db.query('select slug from public.businesses where id = $1', [id])).rows[0].slug;
  const proSlug = await slugOf(bangsar.business_id);
  const basicSlug = await slugOf(ttdi.business_id);
  await page('public links page (Pro): review button first, then the links', `/l/${proSlug}`, null,
    ['Review us on Google', 'View our menu', 'Chat on WhatsApp', 'https://search.google.com/local/writereview?placeid=ChIJDEMO0001']);
  await page('public links page (Basic): review button only', `/l/${basicSlug}`, null, ['Review us on Google'], ['View our menu']);
  let r2 = await get('/l/does-not-exist');
  check('unknown links page is a 404', r2.status === 404, `status ${r2.status}`);

  r2 = await get(`/dashboard/export?location=${bangsar.business_id}&days=7`, owner);
  const lines = r2.text.trim().split('\r\n');
  check('CSV export downloads with a header and one line per scan',
    r2.status === 200 && r2.type.startsWith('text/csv') && r2.disposition.includes('reviewlah-scans-kopi-corner-bangsar-') && lines[0].includes('Date (Malaysia time)') && lines.length > 20,
    `${r2.status} ${r2.type} ${lines.length} lines`);
  check('CSV rows carry Malaysia-time timestamps and readable sources', /\+08:00$/.test(lines[1] || '') && /NFC tap|QR scan|Direct link/.test(lines[1] || ''), lines[1]);
  r2 = await get(`/dashboard/export?location=${ttdi.business_id}&days=7`, owner);
  check('CSV export of a Basic location is refused (sent to the plan page)', r2.status === 307 && r2.location.includes('/dashboard/billing'), `${r2.status} ${r2.location}`);
  r2 = await get(`/dashboard/export?location=${bangsar.business_id}&days=7`, other);
  check('CSV export of someone else\'s location is refused', r2.status === 404, `status ${r2.status}`);
  r2 = await get(`/dashboard/export?location=${bangsar.business_id}&days=7`);
  check('CSV export without login is refused', r2.status === 307 && r2.location.endsWith('/login'), `${r2.status} ${r2.location}`);

  // Plan and payments
  await page('plan page: Pro location and Basic location with both prices', '/dashboard/billing', owner,
    ['Plan and payments', 'What Pro adds', 'switched on for you by the ReviewLah team', 'Get Pro yearly', 'Get Pro monthly', 'RM390', 'RM39', 'your plate and your Basic dashboard keep working']);
  await page('plan page: Basic customer', '/dashboard/billing', other, ['Get Pro yearly', 'No payment yet']);
  await page('plan page: login with no plate', '/dashboard/billing', newcomer, ['No plate is linked to this email yet'], ['Get Pro']);

  const webhook = async (event, { secret = env.STRIPE_WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) => {
    const body = JSON.stringify(event);
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    const response = await fetch(`${BASE}/api/webhooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': `t=${timestamp},v1=${signature}` }, body });
    return { status: response.status, json: await response.json().catch(() => ({})) };
  };
  const isPro = async (id) => (await supabase.db.query('select public.business_is_pro($1) as pro', [id])).rows[0].pro;
  const nowS = () => Math.floor(Date.now() / 1000);
  const subEvent = (id, type, status, extra = {}) => ({
    id, type, created: nowS(),
    data: { object: { id: 'sub_smoke_1', object: 'subscription', status, customer: 'cus_smoke',
      items: { data: [{ current_period_start: nowS(), current_period_end: nowS() + 365 * 86400, price: { recurring: { interval: 'year' } } }] },
      cancel_at_period_end: false, metadata: { business_id: ttdi.business_id }, ...extra } },
  });
  let w = await webhook(subEvent('evt_smoke_bad', 'customer.subscription.created', 'active'), { secret: 'wrong-secret' });
  check('webhook with a wrong signature is refused and changes nothing', w.status === 401 && !(await isPro(ttdi.business_id)), `status ${w.status}`);
  w = await webhook(subEvent('evt_smoke_old', 'customer.subscription.created', 'active'), { timestamp: nowS() - 3600 });
  check('webhook replayed an hour later is refused', w.status === 401, `status ${w.status}`);
  w = await fetch(`${BASE}/api/webhooks/unknown`, { method: 'POST', body: '{}' });
  check('webhook for an unknown provider is a 404', w.status === 404, `status ${w.status}`);
  w = await webhook(subEvent('evt_smoke_1', 'customer.subscription.created', 'active'));
  check('signed webhook activates Pro for that location', w.status === 200 && w.json.outcome === 'applied' && (await isPro(ttdi.business_id)), `${w.status} ${JSON.stringify(w.json)}`);
  w = await webhook(subEvent('evt_smoke_1', 'customer.subscription.created', 'active'));
  check('the same webhook delivered twice is applied once', w.status === 200 && w.json.outcome === 'duplicate', `${w.status} ${JSON.stringify(w.json)}`);
  w = await webhook({ id: 'evt_smoke_inv', type: 'invoice.paid', created: nowS(),
    data: { object: { id: 'inv_smoke_1', number: 'INV-0001', status: 'paid', currency: 'myr', amount_paid: 29000, total: 29000, status_transitions: { paid_at: nowS() },
      hosted_invoice_url: 'https://example.com/invoice/inv_smoke_1', parent: { subscription_details: { subscription: 'sub_smoke_1', metadata: { business_id: ttdi.business_id } } } } } });
  check('invoice webhook records the payment', w.status === 200 && w.json.outcome === 'applied', `${w.status} ${JSON.stringify(w.json)}`);
  await page('plan page after payment: renewal date, cancel button, payment line', '/dashboard/billing', owner,
    ['RM', 'Renews on', 'Cancel renewal', 'RM290', 'PAID', 'https://example.com/invoice/inv_smoke_1']);
  await page('analytics unlocked for the newly paid location', `/dashboard/analytics?location=${ttdi.business_id}`, owner, ['Busiest hours']);
  r = await get('/dashboard/billing', other);
  check('another customer does not see these payments', r.status === 200 && !r.text.includes('inv_smoke_1'), `status ${r.status}`);
  w = await webhook(subEvent('evt_smoke_2', 'customer.subscription.deleted', 'canceled', { canceled_at: nowS() }));
  check('cancellation webhook ends Pro; the plate still redirects', w.status === 200 && !(await isPro(ttdi.business_id)), `${w.status} ${JSON.stringify(w.json)}`);
  r = await get(`/go/${ttdi.plates[0].code}?nfc`, null, { headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1', 'x-forwarded-for': '203.0.113.9' } });
  check('plate of a location whose Pro ended still opens the Google review page', r.status === 302 && r.location === 'https://g.page/r/DEMO-TTDI/review', `${r.status} ${r.location}`);

  // Orders from the public site
  const postOrder = (body) => fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json', origin: BASE }, body: JSON.stringify(body) })
    .then(async (res) => ({ status: res.status, json: await res.json().catch(() => ({})) }));
  let o = await postOrder({ plan: 'month', quantity: 2, businessName: 'Nasi Lemak Wanjo', businessAddress: '', reviewLink: '', email: 'wanjo@example.my' });
  check('an order without address nor Google link is refused', o.status === 400 && o.json.field === 'businessAddress', JSON.stringify(o));
  const address = { line1: '12 Jalan Raja Muda', line2: '', postal_code: '50300', city: 'Kuala Lumpur', state: 'W.P. Kuala Lumpur' };
  o = await postOrder({ plan: 'month', quantity: 2, businessName: 'Nasi Lemak Wanjo', businessAddressParts: { ...address, postal_code: '503' }, email: 'wanjo@example.my', contactName: 'Hafiz', phone: '+60 12-222 3333' });
  check('an order with an incomplete address is refused', o.status === 400 && o.json.field === 'businessAddress' && /postcode/.test(o.json.error || ''), JSON.stringify(o));
  o = await postOrder({ plan: 'month', quantity: 2, businessName: 'Nasi Lemak Wanjo', businessAddressParts: address, email: 'wanjo@example.my', contactName: 'Hafiz', phone: '' });
  check('an order without a phone for the courier is refused', o.status === 400 && o.json.field === 'phone', JSON.stringify(o));
  o = await postOrder({ plan: 'month', quantity: 21, businessName: 'Nasi Lemak Wanjo', businessAddressParts: address, email: 'wanjo@example.my', contactName: 'Hafiz', phone: '+60 12-222 3333' });
  check('more than 20 plates online is refused', o.status === 400 && o.json.field === 'quantity', JSON.stringify(o));
  o = await postOrder({ plan: 'month', quantity: 2, businessName: 'Nasi Lemak Wanjo', businessAddressParts: address, email: 'Wanjo@Example.my', contactName: 'Hafiz', phone: '+60 12-222 3333' });
  check('a valid order opens the Stripe payment page', o.status === 200 && /^https:\/\/checkout\.stripe\.com\//.test(o.json.url || ''), JSON.stringify(o));
  const created = stripeCalls.filter((c) => c.path === '/v1/checkout/sessions').pop();
  check('the checkout carries 2 Pro monthly plans at RM39, 2 plates at RM19 and the promo code', created && created.params.get('mode') === 'subscription' && created.params.get('line_items[0][price_data][unit_amount]') === '3900' && created.params.get('line_items[0][price_data][product]') === 'prod_smoke' && created.params.get('metadata[promo_code]') === 'WELCOMELAH'
    && created.params.get('line_items[0][quantity]') === '2' && created.params.get('line_items[1][price_data][unit_amount]') === '1900' && created.params.get('line_items[1][quantity]') === '2', created ? [...created.params].slice(0, 8).join(' ') : 'no call');
  check('Pro starts as a 14-day trial, and Stripe does not ask the address again', created?.params.get('subscription_data[trial_period_days]') === '14'
    && !created.params.has('shipping_address_collection[allowed_countries][0]') && !created.params.has('phone_number_collection[enabled]'), created ? [...created.params].join(' ') : 'no call');
  const orderRow = (await supabase.db.query("select id, status, review_url, business_address, shipping, phone from public.orders where email = 'wanjo@example.my'")).rows[0];
  check('the order is stored as pending, with a Google Maps search as destination', orderRow?.status === 'pending' && orderRow.review_url.startsWith('https://www.google.com/maps/search/'), JSON.stringify(orderRow));
  check('the delivery address and phone are stored with the order', orderRow?.business_address === '12 Jalan Raja Muda, 50300 Kuala Lumpur, W.P. Kuala Lumpur'
    && orderRow.shipping?.name === 'Hafiz' && orderRow.shipping?.address?.postal_code === '50300' && orderRow.phone === '+60 12-222 3333', JSON.stringify(orderRow));
  o = await postOrder({ plan: 'basic', quantity: 1, businessName: 'Old Page Kopi', businessAddress: 'Ipoh', email: 'oldpage@example.my' });
  const legacy = stripeCalls.filter((c) => c.path === '/v1/checkout/sessions').pop();
  check('an order from an older page still works, and Stripe then asks for the address', o.status === 200 && legacy?.params.get('shipping_address_collection[allowed_countries][0]') === 'MY', JSON.stringify(o));
  await supabase.db.query("delete from public.orders where email = 'oldpage@example.my'");
  const nowS2 = Math.floor(Date.now() / 1000);
  const session = { id: created?.path ? 'cs_smoke_order' : 'x', object: 'checkout.session', payment_status: 'paid', customer: 'cus_smoke_order', subscription: 'sub_smoke_order', invoice: 'in_smoke_order',
    amount_total: 3800, currency: 'myr', created: nowS2, metadata: { order_id: orderRow?.id }, customer_details: { email: 'wanjo@example.my', phone: null } };
  // Stripe usually announces the subscription and the invoice before the checkout itself.
  w = await webhook({ id: 'evt_order_sub', type: 'customer.subscription.created', created: nowS2, data: { object: { id: 'sub_smoke_order', object: 'subscription', status: 'trialing', customer: 'cus_smoke_order',
    items: { data: [{ current_period_start: nowS2, current_period_end: nowS2 + 30 * 86400, price: { recurring: { interval: 'month' } } }] }, metadata: { order_id: orderRow?.id } } } });
  check('a subscription event that arrives before the order is kept aside, without error', w.status === 200 && w.json.outcome === 'unmatched', JSON.stringify(w.json));
  w = await webhook({ id: 'evt_order_inv', type: 'invoice.paid', created: nowS2, data: { object: { id: 'in_smoke_order', status: 'paid', currency: 'myr', amount_paid: 3800, total: 3800, number: 'ORD-0001',
    status_transitions: { paid_at: nowS2 }, hosted_invoice_url: 'https://example.com/invoice/in_smoke_order', parent: { subscription_details: { subscription: 'sub_smoke_order', metadata: { order_id: orderRow?.id } } } } } });
  check('its first invoice is recorded', w.status === 200 && w.json.outcome === 'applied', JSON.stringify(w.json));
  w = await webhook({ id: 'evt_order_done', type: 'checkout.session.completed', created: nowS2, data: { object: session } });
  check('the paid checkout creates the customer, the location and the plates', w.status === 200 && w.json.outcome === 'order_created', JSON.stringify(w.json));
  w = await webhook({ id: 'evt_order_done', type: 'checkout.session.completed', created: nowS2, data: { object: session } });
  check('a redelivered checkout creates nothing more', w.status === 200 && w.json.outcome === 'order_already_created', JSON.stringify(w.json));
  const paidOrder = (await supabase.db.query('select status, business_id, company_id, plate_codes, shipping from public.orders where id = $1', [orderRow?.id])).rows[0];
  check('the order is paid, with 2 plates and the delivery address', paidOrder?.status === 'paid' && paidOrder.plate_codes.length === 2 && paidOrder.shipping?.address?.city === 'Kuala Lumpur', JSON.stringify(paidOrder));
  check('Pro is on for the new location (trial until the first scan)', paidOrder?.business_id && await isPro(paidOrder.business_id));
  const trialSub = (await supabase.db.query("select status from public.subscriptions where provider_subscription_id = 'sub_smoke_order'")).rows[0];
  check('its subscription is a trial', trialSub?.status === 'trialing', JSON.stringify(trialSub));
  const orderPayment = (await supabase.db.query("select business_id, status, amount_cents, invoice_url from public.payments where provider_payment_id = 'in_smoke_order'")).rows[0];
  check('the first payment is attached to the new location, with its invoice', orderPayment?.business_id === paidOrder?.business_id && orderPayment.amount_cents === 3800 && orderPayment.invoice_url, JSON.stringify(orderPayment));
  const tagged = stripeCalls.find((c) => c.method === 'POST' && c.path === '/v1/subscriptions/sub_smoke_order');
  check('the subscription is tagged with the new location at Stripe', tagged?.params.get('metadata[business_id]') === paidOrder?.business_id, tagged ? [...tagged.params].join(' ') : 'no call');
  await page('admin orders: the paid order with what to program and where to ship', '/admin/orders', admin,
    ['Orders', 'Nasi Lemak Wanjo', '2 plates', 'Pro monthly', 'RM38', '12 Jalan Raja Muda', '50300 Kuala Lumpur', 'Not confirmed: the plates open a Google Maps search', `go.reviewlah.my/${paidOrder?.plate_codes?.[0]}?nfc`,
      'Mark as shipped and email the customer', 'J&amp;T Express', 'Tracking number or link', 'LISTING TO CONFIRM', 'Confirm listing and email the customer', 'WhatsApp the customer', 'wa.me/60122223333']);
  await page('admin Google listings page (Google off)', '/admin/google', admin, ['Google listings', 'The Google connection is not set up']);
  await page('admin system page with Telegram alerts', '/admin/system', admin, ['Telegram alerts', 'TELEGRAM_BOT_TOKEN']);
  // The new customer's overview follows the order until the first scan.
  const wanjo = (await supabase.db.query("insert into auth.users (email) values ('wanjo@example.my') returning id, email")).rows[0];
  await page('new customer overview: the order card while the plate is prepared', '/dashboard', wanjo,
    ['Your order', 'Order paid', 'Confirming your Google listing', 'Preparing and testing your plate', 'Place it and tap it once', 'Your Pro billing starts with this first scan', 'Test your plates once they arrive'], ['Shipped on']);
  await page('new customer plan page: Pro on, free until the first scan', '/dashboard/billing', wanjo, ['Pro is on, free for now.', 'starts with the first scan of your plate']);
  await supabase.db.query("update public.orders set status = 'shipped', shipped_at = now() - interval '2 hours', tracking = 'J&T Express · https://jtexpress.my/track?no=JT123' where id = $1", [orderRow?.id]);
  await page('new customer overview: shipped, with the tracking link', '/dashboard', wanjo, ['Shipped on', 'https://jtexpress.my/track?no=JT123', 'Place it and tap it once']);
  await supabase.db.query("insert into public.scans (plate_id, source, created_at) select id, 'nfc', now() - interval '3 hours' from public.plates where code = $1", [paidOrder?.plate_codes?.[0]]);
  // That scan was our own test before shipping: it does not start billing. The customer's scan below does.
  await supabase.db.query("insert into public.scans (plate_id, source, created_at) select id, 'nfc', now() - interval '1 hour' from public.plates where code = $1", [paidOrder?.plate_codes?.[0]]);
  r = await get('/admin/orders', owner);
  check('a customer cannot open the admin orders', r.status === 307, `status ${r.status}`);
  w = await webhook({ id: 'evt_order_refund', type: 'charge.refunded', created: nowS2, data: { object: { id: 'ch_smoke', refunded: true, payment_intent: 'pi_smoke', invoice: 'in_smoke_order' } } });
  const refunded = (await supabase.db.query("select status from public.payments where provider_payment_id = 'in_smoke_order'")).rows[0];
  check('a full refund in Stripe shows the payment as refunded', w.status === 200 && refunded?.status === 'refunded', `${w.status} ${JSON.stringify(refunded)}`);
  await page('admin orders: the shipped order shows the refund and the tracking', '/admin/orders?show=shipped', admin, ['REFUNDED', 'Nasi Lemak Wanjo', 'JT123']);

  // Admin
  await page('admin overview with the all-in-one form and the money figures', '/admin', admin, ['Overview', 'New customer, location and plates', 'Create customer, location and plates', 'Pro locations',
    'Received this month', 'Pro, per month', 'at the first scan', 'in free trial', 'Orders to ship', 'Renewals cancelled']);
  r = await get('/admin', owner);
  check('a customer cannot open the admin', r.status === 307 && r.location.includes('/dashboard'), `${r.status} ${r.location}`);
  r = await get('/admin/customers', null);
  check('a visitor is sent to the login page from the admin', r.status === 307 && r.location.includes('/login'), `${r.status} ${r.location}`);
  await page('admin customers', '/admin/customers', admin, ['Kopi Corner Sdn Bhd', 'Salon Seri', 'aisha@kopicorner.my']);
  await page('admin customers search', '/admin/customers?q=salon', admin, ['Salon Seri'], ['Kopi Corner Sdn Bhd']);
  await page('admin customer page', `/admin/customers/${bangsar.company_id}`, admin,
    ['Kopi Corner Bangsar', 'Kopi Corner TTDI', 'Manual Pro', 'Add a location', 'Customer details', 'go.reviewlah.my', 'Switch Pro off', 'History', 'View their dashboard', 'Delete this customer', 'Type <strong>Kopi Corner Sdn Bhd</strong> to confirm']);
  // Read-only customer view (cookie set by the "View their dashboard" button).
  const viewAs = async (user, companyId, path = '/dashboard') => {
    const c = devSessionCookie(user);
    return get(path, null, { headers: { cookie: `${c.name}=${c.value}; rl_view_as=${companyId}` } });
  };
  r = await viewAs(admin, bangsar.company_id);
  check('admin customer view shows the customer dashboard, read-only', r.status === 200 && r.text.includes('Customer view: ') && r.text.includes('Kopi Corner Bangsar')
    && r.text.includes('Exit customer view') && r.text.includes('aisha@kopicorner.my') && !r.text.includes('Application error'), `status ${r.status}`);
  r = await viewAs(admin, bangsar.company_id, `/dashboard/analytics?location=${bangsar.business_id}`);
  check('admin customer view opens the customer analytics', r.status === 200 && r.text.includes('Customer view: ') && r.text.includes('Busiest hours'), `status ${r.status}`);
  r = await viewAs(admin, bangsar.company_id, '/dashboard/billing');
  check('admin customer view opens the customer plan page', r.status === 200 && r.text.includes('Customer view: ') && r.text.includes('Kopi Corner TTDI'), `status ${r.status}`);
  r = await viewAs(owner, salon?.company_id || bangsar.company_id);
  check('the view cookie does nothing for a customer', r.status === 200 && !r.text.includes('Customer view: ') && !r.text.includes('Salon Seri'), `status ${r.status}`);
  await page('admin customer page shows the addresses of new plates', `/admin/customers/${bangsar.company_id}?ok=created&new=${bangsar.plates[0].code}`, admin,
    ['program these addresses', `https://go.reviewlah.my/${bangsar.plates[0].code}?nfc`, `https://go.reviewlah.my/${bangsar.plates[0].code}?qr`]);
  r = await get(`/admin/customers/${bangsar.company_id}`, owner);
  check('a customer cannot open an admin customer page', r.status === 307, `status ${r.status}`);
  await page('admin plates', '/admin/plates', admin, ['Address in the chip', bangsar.plates[0].code, 'Salon Seri Mont Kiara']);
  await page('admin plans', '/admin/subscriptions', admin, ['Plans', 'Manual', 'Kopi Corner Bangsar']);
  await page('admin support', '/admin/support', admin, ['My plate opens the page on Android', 'Mark as done', 'ben@salonseri.my']);
  await page('admin system', '/admin/system', admin, ['SUPABASE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', '/api/webhooks/stripe', 'Latest payment events', 'customer.subscription.created'], ['dev-webhook-secret', 'dev-service']);

  // Scheduled job
  let c = await fetch(`${BASE}/api/cron/daily`);
  check('the daily job refuses a call without the secret', c.status === 401, `status ${c.status}`);
  c = await fetch(`${BASE}/api/cron/daily`, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
  const cron = await c.json().catch(() => ({}));
  check('the daily job runs with the secret', c.status === 200 && cron.ok === true && cron.maintenance && !cron.maintenance.error, `${c.status} ${JSON.stringify(cron)}`);
  const endTrial = stripeCalls.find((x) => x.method === 'POST' && x.path === '/v1/subscriptions/sub_smoke_order' && x.params.get('trial_end') === 'now');
  check('the daily job starts Pro billing once the shipped plate was scanned', cron.trials?.ended === 1 && Boolean(endTrial), JSON.stringify(cron.trials));

  // Google features are off by default
  r = await get('/dashboard/reviews', owner);
  check('Reviews page does not exist while GBP_ENABLED is off', r.status === 404, `status ${r.status}`);
  r = await get('/dashboard/google', owner);
  check('Google connection page does not exist while GBP_ENABLED is off', r.status === 404, `status ${r.status}`);
  let g = await fetch(`${BASE}/api/google/notifications`, { method: 'POST', body: '{}' });
  check('Pub/Sub endpoint is closed while GBP_ENABLED is off', g.status === 404, `status ${g.status}`);
  g = await fetch(`${BASE}/api/google/callback?code=x&state=y`, { redirect: 'manual' });
  check('OAuth callback is closed while GBP_ENABLED is off', g.status === 404, `status ${g.status}`);
  await page('overview has no Reviews tab while GBP_ENABLED is off', '/dashboard', owner, ['Analytics'], ['/dashboard/reviews']);

  // Legal pages (public)
  await page('privacy policy', '/privacy', null, ['Privacy policy', 'https://www.googleapis.com/auth/business.manage', 'Limited Use', 'Personal Data Protection Act 2010', 'Disconnect Google and delete data', 'does not use it to train its models']);
  await page('terms of service', '/terms', null, ['Terms of service', 'Scans are not reviews', 'review gating', 'Your plate and your Basic dashboard keep working']);
}

// Run against the same app restarted with GBP_ENABLED=true.
export async function google({ page, get, check, supabase, owner, other, admin, bangsar, ttdi, BASE }) {
  await page('overview shows the Reviews tab', '/dashboard', owner, ['/dashboard/reviews']);
  await page('Google connection page: connected, linked listing, delete button', '/dashboard/google', owner,
    ['Google is connected', 'Aisha Rahman', 'Kopi Corner Bangsar', 'Jalan Telawi 3', 'Refresh now', 'Disconnect Google and delete data', 'Reviews and reply drafts are part of Pro'], ['v1.demo']);
  await page('Google connection page: not connected yet', '/dashboard/google', other,
    ['We connect your Google reviews for you', 'click <strong>Approve</strong>', 'Prefer to connect your own Google account?', 'Connect your Google Business Profile', 'never sees your Google password', 'Connect Google', 'Nothing is ever posted automatically']);
  await page('admin Google listings page (Google on)', '/admin/google', admin, ['Google listings', 'Pro locations', 'How to get access to a customer', 'Kopi Corner Bangsar', 'connected by the customer']);
  await page('overview with Google: results since the plate, to do, waiting count', '/dashboard', owner,
    ['Since your plate', 'New Google reviews per month', 'Google rating', 'Reply to ', 'waiting for a reply', 'nav-badge', 'New Google reviews']);
  await page('analytics with Google: reviews figures and the weekly view', `/dashboard/analytics?location=${bangsar.business_id}`, owner,
    ['New Google reviews, 30 days', 'Google rating', 'Reviews replied', 'Scans and new reviews, week by week', 'Scans per day', 'Busiest hours', 'How customers open your review page']);
  await page('reviews inbox, all reviews', `/dashboard/reviews?location=${bangsar.business_id}&filter=all`, owner,
    ['Mei Ling Tan', 'Waited 40 minutes', 'on Google', 'Approve and publish on Google', 'Save draft', 'written by AI in English', 'We are sorry about the wait on Saturday', 'Bahasa Malaysia', 'English', 'Your reply', 'Terima kasih Siti!', 'Rating only, no text', 'Ratings breakdown'], ['中文']);
  const inbox = await page('reviews inbox opens on "To reply", lowest rating first', `/dashboard/reviews?location=${bangsar.business_id}`, owner,
    ['To reply', 'REPLY FIRST', 'Write it myself', 'Review and publish', 'Bahasa Malaysia', 'What customers say', 'Customers love', 'Kopi · 2', 'Could be better', 'Waiting time · 2'], ['Terima kasih Siti!', '中文', 'Parking · ']);
  check('the 2-star review comes before the 5-star one', inbox.text.indexOf('Farid Hakim') > 0 && inbox.text.indexOf('Farid Hakim') < inbox.text.indexOf('Mei Ling Tan'), 'order');
  await page('reviews inbox: to reply only', `/dashboard/reviews?location=${bangsar.business_id}&filter=unreplied`, owner, ['Mei Ling Tan', 'Farid Hakim'], ['Daniel Wong']);
  await page('reviews for a Basic location show the Pro screen', `/dashboard/reviews?location=${ttdi.business_id}`, owner, ['See new Google reviews and reply faster'], ['Mei Ling Tan']);
  await page('another customer sees none of these reviews', '/dashboard/reviews', other, [], ['Mei Ling Tan', 'Farid Hakim']);
  const before = (await supabase.db.query('select count(*)::int as n from public.google_reviews where reply_comment is not null')).rows[0].n;
  check('opening the pages published nothing: replies unchanged, draft still a draft', before === 2
    && (await supabase.db.query('select count(*)::int as n from public.review_reply_drafts')).rows[0].n === 1, `replies ${before}`);

  let g = await fetch(`${BASE}/api/google/notifications`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { data: 'e30=' } }) });
  check('Pub/Sub push without a Google token is refused', g.status === 401, `status ${g.status}`);
  g = await fetch(`${BASE}/api/google/notifications`, { method: 'POST', headers: { authorization: 'Bearer aaa.bbb.ccc' }, body: '{}' });
  check('Pub/Sub push with a forged token is refused', g.status === 401, `status ${g.status}`);
  let r = await get('/api/google/callback?code=abc&state=forged', owner);
  check('OAuth return with a forged state is refused', r.status === 307 && r.location.includes('error=google_state'), `${r.status} ${r.location}`);
  r = await get('/api/google/callback?code=abc&state=x', null);
  check('OAuth return without a session goes to the login page', r.status === 307 && r.location.includes('/login'), `${r.status} ${r.location}`);
}
