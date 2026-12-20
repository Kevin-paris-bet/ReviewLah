import { describe, it, expect, beforeEach } from 'vitest';
import { validateOrder, placeholderReviewUrl, orderTotal, orderEmails, shippedEmail, isPlaceholderReviewUrl, addressText } from '../lib/orders.js';
import { stripe, normalizeEvent } from '../lib/payments/stripe.js';
import { isValidReviewUrl } from '../lib/validation.js';

beforeEach(() => {
  Object.assign(process.env, {
    PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x',
    STRIPE_PRICE_MONTHLY: 'price_month', STRIPE_PRICE_YEARLY: 'price_year', SUPPORT_EMAIL: 'team@reviewlah.my',
  });
  delete process.env.STRIPE_API_URL;
});

const base = { plan: 'month', quantity: 2, businessName: '  Kopi   Corner ', businessAddress: 'Jalan Telawi, Bangsar', email: 'Aisha@Kopi.MY', contactName: 'Aisha', phone: '+60 12-345 6789' };

describe('order form validation', () => {
  it('accepts a complete order and builds a working destination when no Google link is given', () => {
    const r = validateOrder(base);
    expect(r.ok).toBe(true);
    expect(r.order).toMatchObject({ plan: 'month', quantity: 2, email: 'aisha@kopi.my', business_name: 'Kopi Corner', review_link: null });
    expect(r.order.review_url).toBe(placeholderReviewUrl('Kopi Corner', 'Jalan Telawi, Bangsar'));
    expect(isValidReviewUrl(r.order.review_url)).toBe(true);
  });

  it('keeps a valid Google link and refuses anything else', () => {
    expect(validateOrder({ ...base, reviewLink: 'https://g.page/r/kopi/review' }).order.review_url).toBe('https://g.page/r/kopi/review');
    expect(validateOrder({ ...base, reviewLink: 'https://evil.example/review' })).toMatchObject({ ok: false, field: 'reviewLink' });
  });

  it('refuses missing or wrong fields, too many plates and bots', () => {
    expect(validateOrder({ ...base, plan: 'gold' })).toMatchObject({ ok: false, field: 'plan' });
    expect(validateOrder({ ...base, quantity: 0 })).toMatchObject({ ok: false, field: 'quantity' });
    expect(validateOrder({ ...base, quantity: 21 })).toMatchObject({ ok: false, field: 'quantity' });
    expect(validateOrder({ ...base, quantity: 1.5 })).toMatchObject({ ok: false, field: 'quantity' });
    expect(validateOrder({ ...base, businessName: ' ' })).toMatchObject({ ok: false, field: 'businessName' });
    expect(validateOrder({ ...base, businessAddress: '', reviewLink: '' })).toMatchObject({ ok: false, field: 'businessAddress' });
    expect(validateOrder({ ...base, email: 'nope' })).toMatchObject({ ok: false, field: 'email' });
    expect(validateOrder({ ...base, phone: 'call me' })).toMatchObject({ ok: false, field: 'phone' });
    expect(validateOrder({ ...base, website: 'http://spam' })).toMatchObject({ ok: false, field: 'website' });
    expect(validateOrder(null)).toMatchObject({ ok: false });
  });

  it('computes the same totals as the site: only the plates are paid today', () => {
    expect(orderTotal('basic', 2)).toEqual({ plates: 198, pro: 0, today: 198 });
    expect(orderTotal('month', 2)).toEqual({ plates: 38, pro: 78, today: 38 });
    expect(orderTotal('year', 1)).toEqual({ plates: 19, pro: 390, today: 19 });
    expect(orderTotal('month', 3)).toEqual({ plates: 57, pro: 117, today: 57 });
  });

  const parts = { line1: '1 Jalan Telawi', line2: '', postal_code: '59100', city: 'Kuala Lumpur', state: 'W.P. Kuala Lumpur' };
  const current = { ...base, businessAddress: undefined, businessAddressParts: parts };

  it('takes the business address in parts and uses it as the delivery address', () => {
    const r = validateOrder(current);
    expect(r.ok).toBe(true);
    expect(r.order.business_address).toBe('1 Jalan Telawi, 59100 Kuala Lumpur, W.P. Kuala Lumpur');
    expect(r.order.shipping).toEqual({ name: 'Aisha', address: { line1: '1 Jalan Telawi', line2: null, postal_code: '59100', city: 'Kuala Lumpur', state: 'W.P. Kuala Lumpur', country: 'MY' } });
    expect(addressText(r.order.shipping.address)).toBe(r.order.business_address);
  });

  it('delivers to another address when one is given, complete', () => {
    const deliveryAddress = { line1: 'Lot 5, Jalan Ipoh', postal_code: '51200', city: 'Kuala Lumpur', state: 'W.P. Kuala Lumpur' };
    expect(validateOrder({ ...current, deliveryAddress }).order.shipping.address).toMatchObject({ line1: 'Lot 5, Jalan Ipoh', postal_code: '51200' });
    expect(validateOrder({ ...current, deliveryAddress: { line1: 'Lot 5' } })).toMatchObject({ ok: false, field: 'deliveryAddress' });
    expect(validateOrder({ ...current, deliveryAddress: { line1: '', city: '' } }).order.shipping.address.line1).toBe('1 Jalan Telawi');
  });

  it('refuses an incomplete address, and a missing name or phone for the courier', () => {
    expect(validateOrder({ ...current, businessAddressParts: { ...parts, postal_code: '5910' } })).toMatchObject({ ok: false, field: 'businessAddress', error: 'Add a 5-digit postcode of your business.' });
    expect(validateOrder({ ...current, businessAddressParts: { ...parts, state: 'Gotham' } })).toMatchObject({ ok: false, field: 'businessAddress' });
    expect(validateOrder({ ...current, businessAddressParts: {} })).toMatchObject({ ok: false, field: 'businessAddress' });
    expect(validateOrder({ ...current, contactName: ' ' })).toMatchObject({ ok: false, field: 'contactName' });
    expect(validateOrder({ ...current, phone: '' })).toMatchObject({ ok: false, field: 'phone' });
  });

  it('still accepts an order from an older page (one address line, Stripe then asks for the delivery address)', () => {
    const r = validateOrder(base);
    expect(r.ok).toBe(true);
    expect(r.order.shipping).toBeNull();
    expect(validateOrder({ ...base, phone: '' }).ok).toBe(true);
  });
});

describe('order checkout at Stripe', () => {
  const capture = (calls, response) => async (url, init) => {
    // The saved Pro prices, read before the checkout is created.
    if (url.includes('/v1/prices/')) return { ok: true, status: 200, json: async () => (url.endsWith('price_year') ? { active: true, unit_amount: 39000, currency: 'myr', recurring: { interval: 'year' } } : { active: true, unit_amount: 3900, currency: 'myr', recurring: { interval: 'month' } }) };
    calls.push({ url, body: new URLSearchParams(init.body) });
    return { ok: true, status: 200, json: async () => response };
  };

  it('opens a subscription checkout with Pro and the plates at the Pro price', async () => {
    const calls = [];
    const out = await stripe.createOrderCheckout({ orderId: 'ord-1', plan: 'year', quantity: 3, email: 'a@k.my', businessName: 'Kopi', successUrl: 's', cancelUrl: 'c' },
      { fetchImpl: capture(calls, { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' }) });
    expect(out).toEqual({ checkoutId: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' });
    const b = Object.fromEntries(calls[0].body);
    expect(b).toMatchObject({
      mode: 'subscription', 'line_items[0][price]': 'price_year', 'line_items[0][quantity]': '3',
      'line_items[1][price_data][unit_amount]': '1900', 'line_items[1][price_data][currency]': 'myr', 'line_items[1][quantity]': '3',
      'metadata[order_id]': 'ord-1', 'subscription_data[metadata][order_id]': 'ord-1', client_reference_id: 'ord-1',
      'subscription_data[trial_period_days]': '14', customer_email: 'a@k.my', 'metadata[promo_code]': 'WELCOMELAH',
    });
    // The site's code is already applied: shown next to the pay button, no empty code field.
    expect(b['custom_text[submit][message]']).toContain('Promo code WELCOMELAH applied: free shipping');
    expect(b.allow_promotion_codes).toBeUndefined();
    // The address and phone come from the site's form.
    expect(b['shipping_address_collection[allowed_countries][0]']).toBeUndefined();
    expect(b['phone_number_collection[enabled]']).toBeUndefined();
  });

  it('asks Stripe for the delivery address only when the order came without one', async () => {
    const calls = [];
    await stripe.createOrderCheckout({ orderId: 'ord-3', plan: 'basic', quantity: 1, email: 'a@k.my', businessName: 'Kopi', collectShipping: true, successUrl: 's', cancelUrl: 'c' },
      { fetchImpl: capture(calls, { id: 'cs_3', url: 'https://checkout.stripe.com/c/pay/cs_3' }) });
    const b = Object.fromEntries(calls[0].body);
    expect(b).toMatchObject({ 'shipping_address_collection[allowed_countries][0]': 'MY', 'phone_number_collection[enabled]': 'true' });
    expect(b['subscription_data[trial_period_days]']).toBeUndefined();
  });

  it('ends a trial at once', async () => {
    const calls = [];
    await stripe.endTrialNow('sub_7', { fetchImpl: capture(calls, { id: 'sub_7' }) });
    expect(calls[0].url).toContain('/v1/subscriptions/sub_7');
    expect(Object.fromEntries(calls[0].body)).toEqual({ trial_end: 'now', proration_behavior: 'none' });
  });

  it('opens a one-time payment for Basic plates', async () => {
    const calls = [];
    await stripe.createOrderCheckout({ orderId: 'ord-2', plan: 'basic', quantity: 2, email: 'a@k.my', businessName: 'Kopi', successUrl: 's', cancelUrl: 'c' },
      { fetchImpl: capture(calls, { id: 'cs_2', url: 'https://checkout.stripe.com/c/pay/cs_2' }) });
    const b = Object.fromEntries(calls[0].body);
    expect(b).toMatchObject({ mode: 'payment', 'line_items[0][price_data][unit_amount]': '9900', 'line_items[0][quantity]': '2', 'payment_intent_data[metadata][order_id]': 'ord-2', customer_creation: 'always' });
    expect(b['line_items[1][price]']).toBeUndefined();
  });

  it('reads a paid order checkout, and ignores unpaid or unrelated ones', () => {
    const session = {
      id: 'cs_9', object: 'checkout.session', payment_status: 'paid', customer: 'cus_9', subscription: 'sub_9', invoice: 'in_9', amount_total: 18700, currency: 'myr', created: 1794888000,
      metadata: { order_id: 'ord-9' }, customer_details: { email: 'a@k.my', phone: '+60111' },
      collected_information: { shipping_details: { name: 'Aisha', address: { line1: '1 Jalan Telawi', city: 'Kuala Lumpur', country: 'MY' } } },
    };
    expect(normalizeEvent({ id: 'e1', type: 'checkout.session.completed', data: { object: session } }).normalized).toMatchObject({
      kind: 'order', order_id: 'ord-9', checkout_id: 'cs_9', customer_id: 'cus_9', subscription_id: 'sub_9', payment_id: 'in_9',
      amount_cents: 18700, currency: 'MYR', phone: '+60111', shipping: { name: 'Aisha', address: { city: 'Kuala Lumpur' } },
    });
    const oneTime = { ...session, subscription: null, invoice: null, payment_intent: 'pi_9', collected_information: null, shipping_details: { name: 'B', address: { city: 'Ipoh' } } };
    expect(normalizeEvent({ id: 'e2', type: 'checkout.session.completed', data: { object: oneTime } }).normalized).toMatchObject({ payment_id: 'pi_9', subscription_id: null, shipping: { name: 'B' } });
    expect(normalizeEvent({ id: 'e3', type: 'checkout.session.completed', data: { object: { ...session, payment_status: 'unpaid' } } }).normalized).toEqual({ kind: 'ignore' });
    expect(normalizeEvent({ id: 'e4', type: 'checkout.session.completed', data: { object: { ...session, metadata: {} } } }).normalized).toEqual({ kind: 'ignore' });
  });

  it('finds the payment a full refund belongs to', async () => {
    expect(normalizeEvent({ id: 'e5', type: 'charge.refunded', data: { object: { id: 'ch_1', refunded: false } } }).normalized).toEqual({ kind: 'ignore' });
    const viaInvoice = await stripe.resolveRefund({ kind: 'refund', charge_id: 'ch_1', payment_intent: 'pi_1', invoice: 'in_1' });
    expect(viaInvoice).toMatchObject({ kind: 'payment', provider_payment_id: 'in_1', status: 'refunded' });
    const calls = [];
    const viaLookup = await stripe.resolveRefund({ kind: 'refund', charge_id: 'ch_2', payment_intent: 'pi_2', invoice: null },
      { fetchImpl: async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => ({ data: [{ invoice: 'in_2' }] }) }; } });
    expect(viaLookup.provider_payment_id).toBe('in_2');
    expect(calls[0]).toContain('/v1/invoice_payments?payment%5Btype%5D=payment_intent&payment%5Bpayment_intent%5D=pi_2');
    const oneTime = await stripe.resolveRefund({ kind: 'refund', charge_id: 'ch_3', payment_intent: 'pi_3', invoice: null },
      { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }) });
    expect(oneTime.provider_payment_id).toBe('pi_3');
  });
});

describe('order emails', () => {
  const order = { id: 'o1', email: 'a@k.my', business_name: 'Kopi Corner', quantity: 2, plan: 'month', contact_name: 'Aisha', phone: '+6011', business_address: 'Bangsar', review_link: null, other_locations: 'TTDI, 1 plate', amount_cents: 18700, currency: 'MYR', shipping: { name: 'Aisha', address: { line1: '1 Jalan Telawi', city: 'Kuala Lumpur', postal_code: '59100', country: 'MY' } } };

  it('confirms the order to the customer and gives the team what it needs to ship', () => {
    const { customer, admin } = orderEmails(order, { plate_codes: ['ABCDE', 'FGHJK'], existing_customer: false });
    expect(customer.to).toBe('a@k.my');
    expect(customer.text).toContain('2 review plates, Pro × 2, RM78 / month (RM39 per plate)');
    expect(customer.text).toContain('Your promo code WELCOMELAH was applied automatically: free shipping in Malaysia and a 30-day money-back guarantee.');
    expect(customer.text).toContain('find and confirm your Google listing');
    expect(admin.to).toBe('team@reviewlah.my');
    expect(admin.subject).toBe('New order: Kopi Corner — 2 plates, Pro monthly (RM187)');
    expect(admin.text).toContain('59100 Kuala Lumpur');
    expect(admin.text).toContain('https://go.reviewlah.my/ABCDE?nfc');
    expect(admin.text).toContain('No Google link given');
    expect(admin.text).toContain('TTDI, 1 plate');
  });

  it('tells a Pro customer that Pro billing starts at the first scan', () => {
    const { customer } = orderEmails(order, { plate_codes: ['ABCDE'], existing_customer: false });
    expect(customer.text).toContain('free until the first scan of your plate (at the latest 14 days after your order)');
    expect(customer.text).toContain('click Approve');
    const basic = orderEmails({ ...order, plan: 'basic' }, { plate_codes: ['ABCDE'], existing_customer: false }).customer;
    expect(basic.text).not.toContain('Google Business Profile');
  });

  it('emails the tracking details when the order is shipped', () => {
    const mail = shippedEmail({ ...order, tracking: 'J&T Express · https://jtexpress.my/track?no=JT123' });
    expect(mail.to).toBe('a@k.my');
    expect(mail.subject).toBe('Your ReviewLah plates are on the way');
    expect(mail.text).toContain('J&T Express');
    expect(mail.text).toContain('Your Pro billing starts with the first scan');
    expect(mail.html).toContain('Track my parcel');
    const basic = shippedEmail({ ...order, plan: 'basic', quantity: 1, tracking: 'Pos Laju · EP123MY' });
    expect(basic.subject).toBe('Your ReviewLah plate is on the way');
    expect(basic.text).not.toContain('Pro billing');
    expect(basic.html).toContain('Open my dashboard');
  });

  it('recognises a Google listing that is not confirmed yet', () => {
    expect(isPlaceholderReviewUrl(placeholderReviewUrl('Kopi', 'Bangsar'))).toBe(true);
    expect(isPlaceholderReviewUrl('https://g.page/r/kopi/review')).toBe(false);
    expect(isPlaceholderReviewUrl(null)).toBe(false);
  });

  it('skips the team email when no support address is configured', () => {
    delete process.env.SUPPORT_EMAIL;
    expect(orderEmails(order, { plate_codes: ['ABCDE'] }).admin).toBeNull();
  });
});
