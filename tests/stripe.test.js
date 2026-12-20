import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { stripe, signWebhook, signatureHeader, verifySignature, normalizeEvent, normalizeSubscription, normalizeInvoice, formEncode } from '../lib/payments/stripe.js';
import { providerByName, checkoutProvider } from '../lib/payments/index.js';
import { createDb, createUser, makeAdmin, asUser, asService, rpc } from './helpers/db.js';

const SECRET = 'whsec_test_secret';
const BIZ = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  Object.assign(process.env, {
    PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET,
    STRIPE_PRICE_MONTHLY: 'price_month', STRIPE_PRICE_YEARLY: 'price_year',
  });
});

const T0 = 1794888000; // seconds
const event = (type, object, id = `evt_${type}`, created = T0) => ({ id, object: 'event', type, created, data: { object } });
const sub = (overrides = {}) => ({
  id: 'sub_1', object: 'subscription', status: 'active', customer: 'cus_1', cancel_at_period_end: false, cancel_at: null, canceled_at: null,
  items: { data: [{ current_period_start: T0, current_period_end: T0 + 365 * 86400, price: { id: 'price_year', recurring: { interval: 'year' } } }] },
  metadata: { business_id: BIZ }, ...overrides,
});

describe('Stripe adapter registration', () => {
  it('is the checkout provider when PAYMENT_PROVIDER=stripe and keys and prices are set', () => {
    expect(checkoutProvider()?.name).toBe('stripe');
    expect(providerByName('stripe')).toBe(stripe);
    process.env.STRIPE_PRICE_YEARLY = '';
    expect(checkoutProvider()).toBeNull();
  });
});

describe('Stripe webhook signature', () => {
  const body = JSON.stringify(event('customer.subscription.created', sub()));
  const now = T0 * 1000;

  it('accepts a body signed with the endpoint secret', () => {
    expect(verifySignature({ secret: SECRET, header: signatureHeader(SECRET, body, T0 - 1), rawBody: body, now })).toBe(true);
    // Several v1 signatures (secret rotation): one valid is enough.
    const header = `t=${T0},v1=${'0'.repeat(64)},v1=${signWebhook(SECRET, T0, body)}`;
    expect(verifySignature({ secret: SECRET, header, rawBody: body, now })).toBe(true);
  });

  it('rejects a modified body, a wrong secret, a missing header and an old delivery', () => {
    const header = signatureHeader(SECRET, body, T0);
    expect(verifySignature({ secret: SECRET, header, rawBody: `${body} `, now })).toBe(false);
    expect(verifySignature({ secret: 'other', header, rawBody: body, now })).toBe(false);
    expect(verifySignature({ secret: SECRET, header: '', rawBody: body, now })).toBe(false);
    expect(verifySignature({ secret: '', header, rawBody: body, now })).toBe(false);
    expect(verifySignature({ secret: SECRET, header: `t=${T0}`, rawBody: body, now })).toBe(false);
    expect(verifySignature({ secret: SECRET, header: signatureHeader(SECRET, body, T0 - 6 * 60), rawBody: body, now })).toBe(false);
  });

  it('is what the adapter checks on a request', () => {
    const headers = new Headers({ 'stripe-signature': signatureHeader(SECRET, body) });
    expect(stripe.verifyWebhook({ rawBody: body, headers })).toBe(true);
    expect(stripe.verifyWebhook({ rawBody: `${body} `, headers })).toBe(false);
    expect(stripe.verifyWebhook({ rawBody: body, headers: new Headers() })).toBe(false);
  });
});

describe('Stripe events, translated for billing_apply_event', () => {
  it('maps subscription statuses, period (item or subscription level) and renewal flag', () => {
    const active = normalizeEvent(event('customer.subscription.created', sub()));
    expect(active).toMatchObject({ id: 'evt_customer.subscription.created', type: 'customer.subscription.created' });
    expect(active.normalized).toEqual({
      kind: 'subscription', business_id: BIZ, provider_subscription_id: 'sub_1', provider_customer_id: 'cus_1',
      provider_checkout_id: null, status: 'active', billing_interval: 'year',
      current_period_start: new Date(T0 * 1000).toISOString(), current_period_end: new Date((T0 + 365 * 86400) * 1000).toISOString(),
      cancel_at_period_end: false, canceled_at: null, occurred_at: new Date(T0 * 1000).toISOString(),
    });
    const classic = sub({ current_period_start: T0, current_period_end: T0 + 30 * 86400, items: { data: [{ plan: { interval: 'month' } }] } });
    expect(normalizeSubscription(classic, T0)).toMatchObject({ billing_interval: 'month', current_period_end: new Date((T0 + 30 * 86400) * 1000).toISOString() });
    expect(normalizeSubscription(sub({ status: 'past_due' })).status).toBe('past_due');
    expect(normalizeSubscription(sub({ status: 'unpaid' })).status).toBe('past_due');
    expect(normalizeSubscription(sub({ status: 'trialing' })).status).toBe('trialing');
    expect(normalizeSubscription(sub({ status: 'incomplete' })).status).toBe('incomplete');
    expect(normalizeSubscription(sub({ status: 'incomplete_expired' })).status).toBe('canceled');
    expect(normalizeSubscription(sub({ status: 'canceled', canceled_at: T0 + 10 }))).toMatchObject({ status: 'canceled', canceled_at: new Date((T0 + 10) * 1000).toISOString() });
    expect(normalizeSubscription(sub({ cancel_at_period_end: true })).cancel_at_period_end).toBe(true);
    expect(normalizeSubscription(sub({ cancel_at: T0 + 365 * 86400 })).cancel_at_period_end).toBe(true);
    expect(normalizeSubscription(sub({ customer: { id: 'cus_obj' } })).provider_customer_id).toBe('cus_obj');
    expect(normalizeSubscription(sub({ status: 'something_new' }))).toEqual({ kind: 'ignore' });
  });

  it('maps invoices to payments in cents, old and new invoice shapes', () => {
    const invoice = {
      id: 'in_1', number: 'RL-0007', status: 'paid', currency: 'myr', amount_paid: 29000, amount_due: 29000, total: 29000,
      status_transitions: { paid_at: T0 + 60 }, hosted_invoice_url: 'https://invoice.stripe.com/i/in_1',
      parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1', metadata: { business_id: BIZ } } },
    };
    expect(normalizeEvent(event('invoice.paid', invoice)).normalized).toEqual({
      kind: 'payment', provider_payment_id: 'in_1', provider_subscription_id: 'sub_1', business_id: BIZ, status: 'succeeded',
      amount_cents: 29000, currency: 'MYR', paid_at: new Date((T0 + 60) * 1000).toISOString(),
      invoice_url: 'https://invoice.stripe.com/i/in_1', description: 'ReviewLah Pro — invoice RL-0007',
    });
    const classic = { ...invoice, parent: undefined, subscription: 'sub_2', subscription_details: { metadata: { business_id: 'b2' } } };
    expect(normalizeInvoice(classic, 'invoice.paid')).toMatchObject({ provider_subscription_id: 'sub_2', business_id: 'b2' });
    const open = { ...invoice, status: 'open', amount_paid: 0, amount_due: 2900 };
    expect(normalizeInvoice(open, 'invoice.payment_failed')).toMatchObject({ status: 'failed', amount_cents: 2900, paid_at: null });
    expect(normalizeInvoice(open, 'invoice.finalized')).toMatchObject({ status: 'pending' });
    expect(normalizeInvoice({ ...open, status: 'draft' }, 'invoice.finalized')).toEqual({ kind: 'ignore' });
    expect(normalizeInvoice({ ...open, status: 'void' }, 'invoice.finalized')).toEqual({ kind: 'ignore' });
    expect(normalizeInvoice({ ...invoice, amount_paid: 0, total: 0 }, 'invoice.paid')).toEqual({ kind: 'ignore' });
  });

  it('ignores events it does not know and refuses a payload without an id', () => {
    expect(normalizeEvent(event('payment_intent.succeeded', {})).normalized).toEqual({ kind: 'ignore' });
    expect(normalizeEvent(event('checkout.session.completed', { id: 'cs_1' })).normalized).toEqual({ kind: 'ignore' });
    expect(() => stripe.parseWebhook(JSON.stringify({ type: 'customer.subscription.created', data: {} }))).toThrow();
    expect(() => stripe.parseWebhook('not json')).toThrow();
  });
});

describe('Stripe checkout and renewal calls', () => {
  function fakeFetch(calls) {
    return async (url, init) => {
      calls.push({ url, method: init.method, headers: init.headers, body: init.body ? new URLSearchParams(init.body) : null });
      const json = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });
      const path = new URL(url).pathname;
      if (path === '/v1/checkout/sessions' && init.method === 'POST') return json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', customer: null });
      if (path === '/v1/checkout/sessions/cs_test_1') return json({ id: 'cs_test_1', status: 'complete', created: T0, customer: 'cus_1', subscription: sub({ metadata: {} }), metadata: { business_id: 'b' } });
      if (path === '/v1/checkout/sessions/cs_open') return json({ id: 'cs_open', status: 'open', subscription: null });
      if (path.startsWith('/v1/prices/')) { const year = path.endsWith('year'); return json({ active: true, unit_amount: year ? 39000 : 3900, currency: 'myr', recurring: { interval: year ? 'year' : 'month' } }); }
      if (path === '/v1/subscriptions/sub_1') return json(sub({ cancel_at_period_end: true }));
      return json({ error: { message: 'not found' } }, 404);
    };
  }

  it('encodes nested parameters the way Stripe expects', () => {
    expect(formEncode({ a: 1, b: { c: 'x' }, d: [{ e: 2 }], f: ['g'], skip: undefined }).toString())
      .toBe('a=1&b%5Bc%5D=x&d%5B0%5D%5Be%5D=2&f%5B0%5D=g');
  });

  it('opens a hosted subscription checkout for one location with the right price', async () => {
    const calls = [];
    const result = await stripe.createCheckout({
      subscriptionRef: 'row-1', businessId: 'biz-1', businessName: 'Kopi Bangsar', companyId: 'co-1', companyName: 'Kopi Sdn Bhd',
      interval: 'year', email: 'owner@kopi.my', customerId: null,
      successUrl: 'https://www.reviewlah.my/dashboard/billing/return?location=biz-1', cancelUrl: 'https://www.reviewlah.my/dashboard/billing',
    }, { fetchImpl: fakeFetch(calls) });
    expect(result).toEqual({ checkoutId: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', customerId: null });
    expect(calls[0].url).toBe('https://api.stripe.com/v1/prices/price_year');
    const create = calls[1];
    expect(create.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(create.headers.Authorization).toBe('Bearer sk_test_x');
    expect(create.headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    const b = Object.fromEntries(create.body);
    expect(b).toMatchObject({
      mode: 'subscription', 'line_items[0][price]': 'price_year', 'line_items[0][quantity]': '1',
      client_reference_id: 'row-1', 'metadata[business_id]': 'biz-1', 'metadata[subscription_ref]': 'row-1',
      'subscription_data[metadata][business_id]': 'biz-1', customer_email: 'owner@kopi.my',
      success_url: 'https://www.reviewlah.my/dashboard/billing/return?location=biz-1',
    });
    expect(b.customer).toBeUndefined();
  });

  it('reuses the customer already known at the provider and the monthly price', async () => {
    const calls = [];
    await stripe.createCheckout({ subscriptionRef: 'r', businessId: 'b', companyId: 'c', interval: 'month', email: 'o@k.my', customerId: 'cus_9', successUrl: 's', cancelUrl: 'c', quantity: 3 }, { fetchImpl: fakeFetch(calls) });
    const b = Object.fromEntries(calls[1].body);
    expect(b.customer).toBe('cus_9');
    expect(b['line_items[0][quantity]']).toBe('3');
    expect(b.customer_email).toBeUndefined();
    expect(b['line_items[0][price]']).toBe('price_month');
  });

  it('reads a completed checkout back as a subscription event, and nothing for an open one', async () => {
    const calls = [];
    const result = await stripe.fetchCheckout('cs_test_1', { fetchImpl: fakeFetch(calls) });
    expect(calls[0].url).toContain('expand%5B0%5D=subscription');
    expect(result).toMatchObject({ id: 'checkout:cs_test_1:active', normalized: { kind: 'subscription', status: 'active', provider_checkout_id: 'cs_test_1', provider_subscription_id: 'sub_1', business_id: 'b' } });
    expect(await stripe.fetchCheckout('cs_open', { fetchImpl: fakeFetch([]) })).toBeNull();
  });

  it('stops or resumes the renewal, and ends at once for the admin', async () => {
    const calls = [];
    await stripe.setCancelAtPeriodEnd('sub_1', true, { fetchImpl: fakeFetch(calls) });
    await stripe.setCancelAtPeriodEnd('sub_1', false, { fetchImpl: fakeFetch(calls) });
    await stripe.cancelNow('sub_1', { fetchImpl: fakeFetch(calls) });
    expect(calls.map((c) => [c.method, new URL(c.url).pathname, c.body?.get('cancel_at_period_end') ?? null])).toEqual([
      ['POST', '/v1/subscriptions/sub_1', 'true'], ['POST', '/v1/subscriptions/sub_1', 'false'], ['DELETE', '/v1/subscriptions/sub_1', null],
    ]);
  });

  it('starts a fresh customer when the saved one does not exist in this mode', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      const body = new URLSearchParams(init.body);
      if (init.method === 'GET') return { ok: true, status: 200, json: async () => ({ id: 'price_month', active: true, unit_amount: 3900, currency: 'myr', recurring: { interval: 'month' } }) };
      calls.push(body);
      if (body.get('customer')) return { ok: false, status: 400, json: async () => ({ error: { code: 'resource_missing', message: "No such customer: 'cus_test'" } }) };
      return { ok: true, status: 200, json: async () => ({ id: 'cs_live_1', url: 'https://checkout.stripe.com/c/pay/cs_live_1', customer: null }) };
    };
    const result = await stripe.createCheckout({ subscriptionRef: 'r', businessId: 'b', companyId: 'c', interval: 'month', email: 'o@k.my', customerId: 'cus_test', successUrl: 's', cancelUrl: 'c' }, { fetchImpl });
    expect(result).toEqual({ checkoutId: 'cs_live_1', url: 'https://checkout.stripe.com/c/pay/cs_live_1', customerId: null });
    expect(calls[1].get('customer')).toBeNull();
    expect(calls[1].get('customer_update[name]')).toBeNull();
    expect(calls[1].get('customer_email')).toBe('o@k.my');
  });

  it('charges the amount of the site when the saved Stripe price is an older one, or cannot be read', async () => {
    const run = async (answer) => {
      const calls = [];
      const fetchImpl = async (url, init) => {
        if (init.method === 'GET') return answer;
        calls.push(Object.fromEntries(new URLSearchParams(init.body)));
        return { ok: true, status: 200, json: async () => ({ id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' }) };
      };
      await stripe.createCheckout({ subscriptionRef: 'r', businessId: 'b', companyId: 'c', interval: 'month', quantity: 2, email: 'o@k.my', successUrl: 's', cancelUrl: 'c' }, { fetchImpl });
      return calls[0];
    };
    const old = await run({ ok: true, status: 200, json: async () => ({ id: 'price_month', active: true, unit_amount: 2900, currency: 'myr', recurring: { interval: 'month' }, product: 'prod_1' }) });
    expect(old).toMatchObject({ 'line_items[0][price_data][unit_amount]': '3900', 'line_items[0][price_data][recurring][interval]': 'month', 'line_items[0][price_data][product]': 'prod_1', 'line_items[0][quantity]': '2' });
    expect(old['line_items[0][price]']).toBeUndefined();
    const unreadable = await run({ ok: false, status: 403, json: async () => ({ error: { message: 'no' } }) });
    expect(unreadable).toMatchObject({ 'line_items[0][price_data][unit_amount]': '3900', 'line_items[0][price_data][product_data][name]': 'ReviewLah Pro' });
  });

  it('reports a Stripe error with its message', async () => {
    const failing = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'No such price' } }) });
    await expect(stripe.createCheckout({ interval: 'month', successUrl: 's', cancelUrl: 'c' }, { fetchImpl: failing })).rejects.toThrow('No such price');
  });
});

describe('Stripe events applied to the database', () => {
  let db; let business; let owner;
  const isPro = async () => (await db.query('select public.business_is_pro($1) as pro', [business.business_id])).rows[0].pro;
  const apply = (e) => {
    const parsed = stripe.parseWebhook(JSON.stringify(e));
    return asService(db, (tx) => rpc(tx, 'billing_apply_event', {
      p_provider: 'stripe', p_event_id: parsed.id, p_event_type: parsed.type, p_payload: parsed.payload, p_normalized: parsed.normalized,
    }));
  };
  const now = () => Math.floor(Date.now() / 1000);

  beforeAll(async () => {
    db = await createDb();
    const admin = await createUser(db, 'admin@reviewlah.my');
    await makeAdmin(db, admin);
    owner = await createUser(db, 'owner@kopi.my');
    business = await asUser(db, admin, (tx) => rpc(tx, 'admin_create_bundle', {
      p_company_name: 'Kopi', p_owner_email: 'owner@kopi.my', p_contact_name: null, p_phone: null, p_business_name: 'Kopi Bangsar',
      p_address: null, p_review_url: 'https://g.page/r/kopi/review', p_plate_count: 1, p_plate_label: null, p_pro: false, p_pro_until: null, p_company_id: null,
    }));
    await asUser(db, owner, (tx) => rpc(tx, 'claim_account'));
  });

  it('checkout, payment, failed renewal, recovery, stop at period end and cancellation', async () => {
    const pending = await asUser(db, owner, (tx) => rpc(tx, 'billing_begin_checkout', { p_business_id: business.business_id, p_interval: 'month', p_provider: 'stripe' }));
    await asUser(db, owner, (tx) => rpc(tx, 'billing_attach_checkout', { p_subscription_id: pending.subscription_id, p_checkout_id: 'cs_9', p_customer_id: null }));
    expect(await isPro()).toBe(false);

    const t = now();
    const meta = { business_id: business.business_id, subscription_ref: pending.subscription_id };
    const object = (o) => sub({ id: 'sub_9', customer: 'cus_9', metadata: meta, items: { data: [{ current_period_start: t, current_period_end: t + 30 * 86400, price: { recurring: { interval: 'month' } } }] }, ...o });

    await apply(event('customer.subscription.created', object({}), 'evt_1', t));
    expect(await isPro()).toBe(true);
    const row = (await db.query("select status, provider, provider_subscription_id, provider_customer_id, billing_interval from public.subscriptions where provider = 'stripe'")).rows;
    expect(row).toEqual([{ status: 'active', provider: 'stripe', provider_subscription_id: 'sub_9', provider_customer_id: 'cus_9', billing_interval: 'month' }]);

    const invoice = { id: 'in_9', status: 'paid', currency: 'myr', amount_paid: 2900, total: 2900, status_transitions: { paid_at: t }, parent: { subscription_details: { subscription: 'sub_9', metadata: meta } } };
    await apply(event('invoice.paid', invoice, 'evt_2', t + 1));
    // A redelivery is applied once.
    await apply(event('invoice.paid', invoice, 'evt_2', t + 1));
    const payments = (await db.query('select status, amount_cents, currency from public.payments')).rows;
    expect(payments).toEqual([{ status: 'succeeded', amount_cents: 2900, currency: 'MYR' }]);

    await apply(event('customer.subscription.updated', object({ status: 'past_due' }), 'evt_3', t + 2));
    expect(await isPro()).toBe(true); // grace period while Stripe retries
    await apply(event('customer.subscription.updated', object({ status: 'active' }), 'evt_4', t + 3));
    // An older event never overwrites a newer state.
    await apply(event('customer.subscription.updated', object({ status: 'past_due' }), 'evt_old', t + 2));
    expect((await db.query("select status from public.subscriptions where provider = 'stripe'")).rows[0].status).toBe('active');

    await apply(event('customer.subscription.updated', object({ cancel_at_period_end: true }), 'evt_5', t + 4));
    expect((await db.query("select cancel_at_period_end from public.subscriptions where provider = 'stripe'")).rows[0].cancel_at_period_end).toBe(true);
    expect(await isPro()).toBe(true);

    await apply(event('customer.subscription.deleted', object({ status: 'canceled', canceled_at: t + 5, ended_at: t + 5 }), 'evt_6', t + 5));
    expect(await isPro()).toBe(false);
    // The plate keeps working: it is still there and active.
    const plates = (await db.query('select count(*)::int as n from public.plates where business_id = $1', [business.business_id])).rows[0].n;
    expect(plates).toBe(1);
  });
});
