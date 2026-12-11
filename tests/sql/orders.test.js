import { describe, it, expect, beforeAll } from 'vitest';
import { createDb, createUser, makeAdmin, asUser, asService, rpc, rejected } from '../helpers/db.js';

const URL = 'https://www.google.com/maps/search/?api=1&query=Kopi%20Corner';

async function newOrder(db, overrides = {}) {
  const row = {
    plan: 'month', quantity: 2, email: 'Owner@Kopi.my', contact_name: 'Aisha', phone: '+60 12-345 6789',
    business_name: 'Kopi Corner', business_address: 'Jalan Telawi, Bangsar', review_link: null, review_url: URL, ...overrides,
  };
  const cols = Object.keys(row);
  const { rows } = await db.query(
    `insert into public.orders (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning id`,
    Object.values(row),
  );
  return rows[0].id;
}

const fulfill = (db, id, extra = {}) => asService(db, (tx) => rpc(tx, 'order_fulfill', {
  p_order_id: id, p_checkout_id: 'cs_1', p_customer_id: 'cus_1', p_subscription_id: 'sub_1', p_payment_id: 'in_1',
  p_amount_cents: 18700, p_currency: 'myr', p_shipping: { name: 'Aisha', address: { city: 'Kuala Lumpur' } }, p_phone: '+60111', ...extra,
}));

describe('orders paid on the site', () => {
  let db; let admin; let owner;
  beforeAll(async () => {
    db = await createDb();
    admin = await createUser(db, 'admin@reviewlah.my');
    await makeAdmin(db, admin);
    owner = await createUser(db, 'owner@kopi.my');
  });

  it('creates the customer, the location and its plates once, and marks the order paid', async () => {
    const id = await newOrder(db);
    const first = await fulfill(db, id);
    expect(first).toMatchObject({ first: true, status: 'paid', plan: 'month', existing_customer: false });
    expect(first.plate_codes).toHaveLength(2);

    const again = await fulfill(db, id);
    expect(again).toMatchObject({ first: false, business_id: first.business_id, plate_codes: first.plate_codes });

    const order = (await db.query('select * from public.orders where id = $1', [id])).rows[0];
    expect(order).toMatchObject({ status: 'paid', provider_subscription_id: 'sub_1', provider_payment_id: 'in_1', amount_cents: 18700, currency: 'MYR', company_id: first.company_id });
    const plates = (await db.query('select code, destination_url, owner_email from public.plates where business_id = $1 order by code', [first.business_id])).rows;
    expect(plates.map((p) => p.code).sort()).toEqual([...first.plate_codes].sort());
    expect(plates.every((p) => p.destination_url === URL && p.owner_email === 'owner@kopi.my')).toBe(true);
    const company = (await db.query('select owner_email, owner_id, contact_name from public.companies where id = $1', [first.company_id])).rows[0];
    expect(company).toMatchObject({ owner_email: 'owner@kopi.my', owner_id: owner.id, contact_name: 'Aisha' });
    // Pro is never granted by the order itself: only by the subscription event.
    expect((await db.query('select public.business_is_pro($1) as pro', [first.business_id])).rows[0].pro).toBe(false);
  });

  it('adds a second order of the same customer as a new location of the same company', async () => {
    const id = await newOrder(db, { business_name: 'Kopi Corner TTDI', plan: 'basic', quantity: 1 });
    const result = await fulfill(db, id, { p_checkout_id: 'cs_2', p_subscription_id: null, p_payment_id: 'pi_2' });
    expect(result).toMatchObject({ first: true, existing_customer: true });
    const companies = (await db.query("select count(*)::int as n from public.companies where owner_email = 'owner@kopi.my'")).rows[0].n;
    expect(companies).toBe(1);
  });

  it('is reserved to the service role and readable by admins only', async () => {
    const id = await newOrder(db, { email: 'x@y.my' });
    const err = await rejected(asUser(db, owner, (tx) => rpc(tx, 'order_fulfill', {
      p_order_id: id, p_checkout_id: null, p_customer_id: null, p_subscription_id: null, p_payment_id: null,
      p_amount_cents: null, p_currency: null, p_shipping: null, p_phone: null,
    })));
    expect(err.message).toMatch(/permission denied/);
    const asOwner = await asUser(db, owner, (tx) => tx.query('select count(*)::int as n from public.orders'));
    expect(asOwner.rows[0].n).toBe(0);
    const asAdmin = await asUser(db, admin, (tx) => tx.query('select count(*)::int as n from public.orders'));
    expect(asAdmin.rows[0].n).toBe(3);
  });

  it('lets the admin mark an order shipped and back', async () => {
    const id = (await db.query("select id from public.orders where status = 'paid' order by created_at limit 1")).rows[0].id;
    await asUser(db, admin, (tx) => rpc(tx, 'admin_order_set_shipped', { p_order_id: id, p_shipped: true, p_tracking: 'MY123' }));
    expect((await db.query('select status, tracking from public.orders where id = $1', [id])).rows[0]).toEqual({ status: 'shipped', tracking: 'MY123' });
    await asUser(db, admin, (tx) => rpc(tx, 'admin_order_set_shipped', { p_order_id: id, p_shipped: false, p_tracking: null }));
    expect((await db.query('select status from public.orders where id = $1', [id])).rows[0].status).toBe('paid');
    const denied = await rejected(asUser(db, owner, (tx) => rpc(tx, 'admin_order_set_shipped', { p_order_id: id, p_shipped: true, p_tracking: null })));
    expect(denied.message).toMatch(/not_allowed/);
    const pending = (await db.query("select id from public.orders where status = 'pending' limit 1")).rows[0].id;
    expect((await rejected(asUser(db, admin, (tx) => rpc(tx, 'admin_order_set_shipped', { p_order_id: pending, p_shipped: true, p_tracking: null })))).message).toMatch(/not_found/);
  });

  it('removes unpaid orders after 7 days only', async () => {
    const old = await newOrder(db, { email: 'old@y.my' });
    await db.query("update public.orders set created_at = now() - interval '8 days' where id = $1", [old]);
    const removed = await asService(db, (tx) => rpc(tx, 'orders_cleanup', {}));
    expect(removed).toBe(1);
    expect((await db.query("select count(*)::int as n from public.orders where status = 'pending'")).rows[0].n).toBe(1);
  });
});

describe('deleting a customer from the admin', () => {
  let db; let admin; let owner;
  beforeAll(async () => {
    db = await createDb();
    admin = await createUser(db, 'admin@reviewlah.my');
    await makeAdmin(db, admin);
    owner = await createUser(db, 'test@kopi.my');
  });

  it('removes the customer, its locations, plates and scans, and keeps the order for the records', async () => {
    const id = await newOrder(db, { email: 'test@kopi.my', business_name: 'Test Kopi', plan: 'basic' });
    const done = await fulfill(db, id, { p_subscription_id: null, p_payment_id: 'pi_t' });
    const plates = (await db.query('select id from public.plates where business_id = $1', [done.business_id])).rows;
    await db.query("insert into public.scans (plate_id, source) values ($1, 'nfc'), ($1, 'qr')", [plates[0].id]);

    const typo = await rejected(asUser(db, admin, (tx) => rpc(tx, 'admin_delete_customer', { p_company_id: done.company_id, p_confirm: 'Test Kopi!' })));
    expect(typo.message).toMatch(/confirm_mismatch/);
    const notAdmin = await rejected(asUser(db, owner, (tx) => rpc(tx, 'admin_delete_customer', { p_company_id: done.company_id, p_confirm: 'Test Kopi' })));
    expect(notAdmin.message).toMatch(/not_allowed/);

    const out = await asUser(db, admin, (tx) => rpc(tx, 'admin_delete_customer', { p_company_id: done.company_id, p_confirm: ' test kopi ' }));
    expect(out).toMatchObject({ name: 'Test Kopi', locations: 1, plates: 2 });
    const left = async (sql, args) => (await db.query(sql, args)).rows[0].n;
    expect(await left('select count(*)::int as n from public.companies where id = $1', [done.company_id])).toBe(0);
    expect(await left('select count(*)::int as n from public.businesses where id = $1', [done.business_id])).toBe(0);
    expect(await left('select count(*)::int as n from public.scans where plate_id = $1', [plates[0].id])).toBe(0);
    const order = (await db.query('select status, company_id, business_id from public.orders where id = $1', [id])).rows[0];
    expect(order).toMatchObject({ status: 'paid', company_id: null, business_id: null });
    expect(await left("select count(*)::int as n from public.audit_log where action = 'company.deleted' and entity_id = $1", [done.company_id])).toBe(1);
  });

  it('refuses while a paid Pro plan is still running', async () => {
    const id = await newOrder(db, { email: 'pro@kopi.my', business_name: 'Pro Kopi', plan: 'month' });
    const done = await fulfill(db, id, { p_checkout_id: 'cs_pro', p_subscription_id: 'sub_pro', p_payment_id: 'in_pro' });
    await db.query("insert into public.subscriptions (business_id, status, provider, provider_subscription_id, billing_interval) values ($1, 'trialing', 'stripe', 'sub_pro', 'month')", [done.business_id]);
    const err = await rejected(asUser(db, admin, (tx) => rpc(tx, 'admin_delete_customer', { p_company_id: done.company_id, p_confirm: 'Pro Kopi' })));
    expect(err.message).toMatch(/has_paid_subscription/);
    expect((await db.query('select count(*)::int as n from public.companies where id = $1', [done.company_id])).rows[0].n).toBe(1);
  });
});
