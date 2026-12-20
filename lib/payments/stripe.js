// Stripe Billing adapter (hosted Stripe Checkout in subscription mode + Subscriptions + webhooks).
// Docs: https://docs.stripe.com/billing/subscriptions/build-subscriptions?ui=stripe-hosted
//
// Environment (Vercel): STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PRICE_MONTHLY,
// STRIPE_PRICE_YEARLY, and optionally STRIPE_API_VERSION. Test keys (sk_test_...) and live keys
// (sk_live_...) use the same code: the key decides the mode.
// The amounts charged come from lib/plans.js (what the site shows). The Stripe prices in the
// variables are used when their amount matches; otherwise the same amount is sent inline under the
// same Stripe product, so the page shown and the amount charged can never differ (see proLine).
//
// No SDK: the REST API is called with fetch (form-encoded), like the rest of the app, so the
// adapter is easy to test with a fake fetch. Both the classic and the 2025+ ("basil") object
// shapes are read (period dates on the subscription item, invoice.parent.subscription_details).
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { stripeConfig } from '../env.js';
import { PLATE_PRICE, PRO_PLATE_PRICE, PRO_PRICES, PRO_ORDER_TRIAL_DAYS, PROMO } from '../plans.js';

const NAME = 'stripe';
const WEBHOOK_TOLERANCE_S = 5 * 60;

// Stripe subscription status -> ours. "unpaid" (retries exhausted, subscription kept open) and
// "paused" keep the grace period of past_due; the daily job then closes Pro.
const STATUS = {
  incomplete: 'incomplete', incomplete_expired: 'canceled', trialing: 'trialing', active: 'active',
  past_due: 'past_due', unpaid: 'past_due', paused: 'past_due', canceled: 'canceled',
};
const INTERVAL = { month: 'month', year: 'year' };

/** Flattens { a: { b: 1 }, c: [ { d: 2 } ] } into a=..., a[b]=1, c[0][d]=2 (Stripe's form encoding). */
export function formEncode(data, prefix = '', out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(data || {})) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) value.forEach((item, i) => (typeof item === 'object' ? formEncode(item, `${name}[${i}]`, out) : out.append(`${name}[${i}]`, String(item))));
    else if (typeof value === 'object') formEncode(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

async function call(path, { method = 'POST', body, query, fetchImpl = fetch, idempotent = true } = {}) {
  const config = stripeConfig();
  const qs = query ? `?${formEncode(query).toString()}` : '';
  const headers = {
    Authorization: `Bearer ${config.secretKey}`,
    ...(config.apiVersion ? { 'Stripe-Version': config.apiVersion } : {}),
  };
  if (method === 'POST') {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotent) headers['Idempotency-Key'] = randomUUID();
  }
  const response = await fetchImpl(`${config.apiUrl || 'https://api.stripe.com'}${path}${qs}`, {
    method,
    headers,
    body: method === 'POST' ? formEncode(body || {}).toString() : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`Stripe ${method} ${path} answered ${response.status}: ${data?.error?.message || data?.error?.code || 'error'}`);
    error.status = response.status;
    error.code = data?.error?.code || '';
    throw error;
  }
  return data;
}

function toIso(seconds) {
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

const idOf = (value) => (value && typeof value === 'object' ? value.id : value) || null;

/** A Subscription object (webhook data.object or API response) -> billing_apply_event JSON. */
export function normalizeSubscription(sub, occurredAt) {
  const status = STATUS[String(sub?.status || '').toLowerCase()];
  if (!sub?.id || !status) return { kind: 'ignore' };
  const meta = sub.metadata || {};
  const item = sub.items?.data?.[0] || {};
  const periodStart = sub.current_period_start ?? item.current_period_start;
  const periodEnd = sub.current_period_end ?? item.current_period_end;
  const interval = item.price?.recurring?.interval || item.plan?.interval || sub.plan?.interval;
  // Newer API versions may express "stop at the end of the period" as cancel_at = period end.
  const cancelAtEnd = typeof sub.cancel_at_period_end === 'boolean'
    ? sub.cancel_at_period_end || Boolean(sub.cancel_at && periodEnd && Number(sub.cancel_at) <= Number(periodEnd) && status !== 'canceled')
    : null;
  return {
    kind: 'subscription',
    business_id: meta.business_id || null,
    provider_subscription_id: sub.id,
    provider_customer_id: idOf(sub.customer),
    provider_checkout_id: meta.checkout_id || null,
    status,
    billing_interval: INTERVAL[String(interval || '').toLowerCase()] || null,
    current_period_start: toIso(periodStart),
    current_period_end: toIso(periodEnd),
    cancel_at_period_end: cancelAtEnd,
    canceled_at: toIso(sub.canceled_at) || (status === 'canceled' ? toIso(sub.ended_at) : null),
    occurred_at: toIso(occurredAt) || new Date().toISOString(),
  };
}

function invoiceSubscription(invoice) {
  const details = invoice.parent?.subscription_details || invoice.subscription_details || {};
  return {
    id: idOf(invoice.subscription) || idOf(details.subscription) || idOf(invoice.lines?.data?.[0]?.subscription) || null,
    metadata: details.metadata || invoice.metadata || {},
  };
}

/** An Invoice object -> billing_apply_event JSON (one payment line per invoice). */
export function normalizeInvoice(invoice, eventType = '') {
  if (!invoice?.id) return { kind: 'ignore' };
  const status = String(invoice.status || '').toLowerCase();
  const paid = status === 'paid' || eventType === 'invoice.paid' || eventType === 'invoice.payment_succeeded';
  const failed = eventType === 'invoice.payment_failed';
  if (!paid && (status === 'draft' || status === 'void')) return { kind: 'ignore' };
  // A RM0 invoice (trial, 100% coupon) is not a payment.
  const amount = Number(paid ? invoice.amount_paid ?? invoice.total : invoice.amount_due ?? invoice.total) || 0;
  if (amount === 0) return { kind: 'ignore' };
  const subscription = invoiceSubscription(invoice);
  return {
    kind: 'payment',
    provider_payment_id: invoice.id,
    provider_subscription_id: subscription.id,
    business_id: subscription.metadata.business_id || null,
    status: paid ? 'succeeded' : failed ? 'failed' : 'pending',
    amount_cents: Math.round(amount),
    currency: String(invoice.currency || 'myr').toUpperCase(),
    paid_at: paid ? toIso(invoice.status_transitions?.paid_at) || new Date().toISOString() : null,
    invoice_url: invoice.hosted_invoice_url || invoice.invoice_pdf || null,
    description: invoice.number ? `ReviewLah Pro — invoice ${invoice.number}` : 'ReviewLah Pro',
  };
}

/** A completed Checkout of a site order (metadata.order_id) -> what order_fulfill() needs. */
export function normalizeOrderSession(session) {
  const orderId = session?.metadata?.order_id;
  if (!session?.id || !orderId) return { kind: 'ignore' };
  if (!['paid', 'no_payment_required'].includes(String(session.payment_status))) return { kind: 'ignore' };
  const details = session.collected_information?.shipping_details || session.shipping_details || null;
  const shipping = details ? { name: details.name || null, address: details.address || null } : null;
  return {
    kind: 'order',
    order_id: orderId,
    checkout_id: session.id,
    customer_id: idOf(session.customer),
    subscription_id: idOf(session.subscription),
    // The first payment: the invoice of a subscription checkout, the PaymentIntent otherwise.
    payment_id: idOf(session.invoice) || idOf(session.payment_intent),
    amount_cents: Number.isFinite(Number(session.amount_total)) ? Math.round(Number(session.amount_total)) : null,
    currency: String(session.currency || 'myr').toUpperCase(),
    shipping,
    phone: session.customer_details?.phone || null,
    email: session.customer_details?.email || session.customer_email || null,
    occurred_at: toIso(session.created) || new Date().toISOString(),
  };
}

/** A fully refunded charge -> the payment to mark refunded (resolved by resolveRefund). */
export function normalizeRefund(charge) {
  if (!charge?.id || !charge.refunded) return { kind: 'ignore' };
  return { kind: 'refund', charge_id: charge.id, payment_intent: idOf(charge.payment_intent), invoice: idOf(charge.invoice) };
}

/** A webhook event -> { id, type, payload, normalized }. */
export function normalizeEvent(event) {
  const type = String(event?.type || '');
  const object = event?.data?.object || {};
  let normalized = { kind: 'ignore' };
  if (type.startsWith('customer.subscription.')) normalized = normalizeSubscription(object, event.created);
  else if (['invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed', 'invoice.finalized'].includes(type)) normalized = normalizeInvoice(object, type);
  else if (type === 'checkout.session.completed') normalized = normalizeOrderSession(object);
  else if (type === 'charge.refunded') normalized = normalizeRefund(object);
  return { id: String(event?.id || ''), type, payload: event, normalized };
}

/** Stripe-Signature: t=<seconds>,v1=<hex HMAC-SHA256 of "t.body">. Used by tests and the smoke run. */
export function signWebhook(secret, timestamp, rawBody) {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

export function signatureHeader(secret, rawBody, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${signWebhook(secret, timestamp, rawBody)}`;
}

export function verifySignature({ secret, header, rawBody, now = Date.now() }) {
  if (!secret || !header) return false;
  const parts = String(header).split(',').map((p) => p.trim().split('='));
  const timestamp = parts.find(([k]) => k === 't')?.[1];
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  const sent = Number(timestamp);
  if (!Number.isFinite(sent) || !signatures.length || Math.abs(now / 1000 - sent) > WEBHOOK_TOLERANCE_S) return false;
  const expected = Buffer.from(signWebhook(secret, timestamp, rawBody));
  return signatures.some((sig) => {
    const given = Buffer.from(String(sig).toLowerCase());
    return given.length === expected.length && timingSafeEqual(expected, given);
  });
}

/** The Pro line of a checkout: the saved Stripe price when it has today's amount, else that amount inline. */
async function proLine(interval, quantity, fetchImpl) {
  const c = stripeConfig();
  const id = interval === 'year' ? c.priceYearly : c.priceMonthly;
  const amount = PRO_PRICES[interval].amount * 100;
  let product = null;
  try {
    const price = await call(`/v1/prices/${encodeURIComponent(id)}`, { method: 'GET', fetchImpl });
    if (price.active !== false && price.unit_amount === amount && price.currency === 'myr' && price.recurring?.interval === interval) return { price: id, quantity };
    product = idOf(price.product);
  } catch (error) {
    console.error('[stripe] saved price not readable, amount sent inline', error?.message);
  }
  return {
    price_data: {
      currency: 'myr', unit_amount: amount, recurring: { interval }, tax_behavior: 'inclusive',
      ...(product ? { product } : { product_data: { name: 'ReviewLah Pro' } }),
    },
    quantity,
  };
}

export const stripe = {
  name: NAME,

  isConfigured() {
    const c = stripeConfig();
    return Boolean(c.secretKey && c.priceMonthly && c.priceYearly);
  },

  canReceiveWebhooks() {
    return Boolean(stripeConfig().webhookSecret);
  },

  async createCheckout(input, { fetchImpl = fetch } = {}) {
    const metadata = { business_id: input.businessId, company_id: input.companyId, subscription_ref: input.subscriptionRef };
    const body = {
      mode: 'subscription',
      line_items: [await proLine(input.interval === 'year' ? 'year' : 'month', Math.max(1, Number(input.quantity) || 1), fetchImpl)],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.subscriptionRef,
      metadata,
      subscription_data: { metadata, description: input.businessName ? `ReviewLah Pro — ${input.businessName}`.slice(0, 500) : undefined },
      ...(input.customerId ? { customer: input.customerId, customer_update: { name: 'auto', address: 'auto' } } : { customer_email: input.email || undefined }),
      billing_address_collection: 'auto',
      allow_promotion_codes: 'true',
    };
    let data;
    try {
      data = await call('/v1/checkout/sessions', { body, fetchImpl });
    } catch (error) {
      // A customer saved in another mode (test vs live) or deleted at Stripe: start a fresh one.
      if (!input.customerId || error.code !== 'resource_missing') throw error;
      const { customer, customer_update: _, ...rest } = body;
      data = await call('/v1/checkout/sessions', { body: { ...rest, customer_email: input.email || undefined }, fetchImpl });
      input = { ...input, customerId: null };
    }
    if (!data.id || !data.url) throw new Error('Stripe did not return a checkout address');
    return { checkoutId: data.id, url: data.url, customerId: idOf(data.customer) || input.customerId || null };
  },

  verifyWebhook({ rawBody, headers }) {
    return verifySignature({ secret: stripeConfig().webhookSecret, header: headers.get('stripe-signature'), rawBody });
  },

  parseWebhook(rawBody) {
    const event = normalizeEvent(JSON.parse(rawBody));
    if (!event.id) throw new Error('event without id');
    return event;
  },

  // After the customer returns from Stripe Checkout: read the session with its subscription.
  async fetchCheckout(checkoutId, { fetchImpl = fetch } = {}) {
    const session = await call(`/v1/checkout/sessions/${encodeURIComponent(checkoutId)}`, {
      method: 'GET', query: { expand: ['subscription'] }, fetchImpl,
    });
    if (String(session.status) !== 'complete' || !session.subscription) return null;
    const sub = typeof session.subscription === 'object'
      ? session.subscription
      : await call(`/v1/subscriptions/${encodeURIComponent(session.subscription)}`, { method: 'GET', fetchImpl });
    const normalized = normalizeSubscription(sub, session.created);
    if (normalized.kind !== 'subscription') return null;
    normalized.provider_checkout_id = session.id;
    normalized.provider_customer_id = normalized.provider_customer_id || idOf(session.customer);
    normalized.business_id = normalized.business_id || session.metadata?.business_id || null;
    // Never newer than a real webhook: the reconciliation must not overwrite a later event.
    normalized.occurred_at = toIso(session.created) || normalized.occurred_at;
    return { id: `checkout:${session.id}:${sub.status}`, type: 'checkout.reconciled', payload: { checkout_id: session.id, subscription_id: sub.id }, normalized };
  },

  // Order from the public site: plates paid once, plus one Pro plan per plate when Pro is chosen
  // (Stripe adds the one-time plate line to the first invoice of the subscription).
  async createOrderCheckout(input, { fetchImpl = fetch } = {}) {
    const pro = input.plan === 'month' || input.plan === 'year';
    const metadata = { order_id: input.orderId, plan: input.plan, quantity: String(input.quantity), promo_code: PROMO.code };
    const plate = {
      price_data: {
        currency: 'myr',
        unit_amount: (pro ? PRO_PLATE_PRICE : PLATE_PRICE) * 100,
        product_data: {
          name: pro ? 'ReviewLah NFC + QR review plate (with Pro)' : 'ReviewLah NFC + QR review plate',
          description: `Configured and tested before delivery. Code ${PROMO.code}: ${PROMO.summary}.`,
        },
      },
      quantity: input.quantity,
    };
    const body = {
      mode: pro ? 'subscription' : 'payment',
      line_items: pro ? [await proLine(input.plan, input.quantity, fetchImpl), plate] : [plate],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.orderId,
      customer_email: input.email,
      metadata,
      ...(pro
        // Pro is free until the plate's first scan (the daily job then ends the trial), at the latest PRO_ORDER_TRIAL_DAYS.
        ? { subscription_data: { metadata, description: `ReviewLah Pro — ${input.businessName}`.slice(0, 500), trial_period_days: String(PRO_ORDER_TRIAL_DAYS) } }
        : { payment_intent_data: { metadata, description: `ReviewLah order — ${input.businessName}`.slice(0, 500) }, customer_creation: 'always' }),
      // The delivery address and phone are entered once, on the site's checkout form. Stripe only
      // asks for them when the order came without (an older page still open in a browser).
      ...(input.collectShipping ? { shipping_address_collection: { allowed_countries: ['MY'] }, phone_number_collection: { enabled: 'true' } } : {}),
      billing_address_collection: 'auto',
      // The site's code is already applied: no empty code field, only its confirmation next to the pay button.
      custom_text: { submit: { message: `Promo code ${PROMO.code} applied: ${PROMO.summary}.` } },
    };
    const data = await call('/v1/checkout/sessions', { body, fetchImpl });
    if (!data.id || !data.url) throw new Error('Stripe did not return a checkout address');
    return { checkoutId: data.id, url: data.url };
  },

  /** Ends a trial now: the first period of Pro is invoiced and charged at once. */
  async endTrialNow(providerSubscriptionId, { fetchImpl = fetch } = {}) {
    await call(`/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { body: { trial_end: 'now', proration_behavior: 'none' }, fetchImpl });
  },

  /** The subscription created by an order, as a billing_apply_event payload for that location. */
  async fetchSubscription(providerSubscriptionId, businessId, { fetchImpl = fetch } = {}) {
    const sub = await call(`/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { method: 'GET', fetchImpl });
    const normalized = normalizeSubscription(sub, Math.floor(Date.now() / 1000));
    if (normalized.kind !== 'subscription') return null;
    normalized.business_id = businessId;
    return normalized;
  },

  /** Writes the location on the subscription so that later events carry it. Best effort. */
  async tagSubscription(providerSubscriptionId, metadata, { fetchImpl = fetch } = {}) {
    await call(`/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { body: { metadata }, fetchImpl });
  },

  /** charge.refunded -> the payment line it refunds (invoice of a subscription, or the PaymentIntent). */
  async resolveRefund(refund, { fetchImpl = fetch } = {}) {
    let paymentId = refund.invoice;
    if (!paymentId && refund.payment_intent) {
      try {
        const list = await call('/v1/invoice_payments', {
          method: 'GET', query: { payment: { type: 'payment_intent', payment_intent: refund.payment_intent }, limit: 1 }, fetchImpl,
        });
        paymentId = idOf(list?.data?.[0]?.invoice);
      } catch {
        paymentId = null; // older API versions: no invoice payments, the PaymentIntent is the payment
      }
    }
    paymentId = paymentId || refund.payment_intent;
    if (!paymentId) return { kind: 'ignore' };
    return { kind: 'payment', provider_payment_id: paymentId, provider_subscription_id: null, business_id: null, status: 'refunded', amount_cents: 0, currency: 'MYR', paid_at: null, invoice_url: null, description: null };
  },

  async setCancelAtPeriodEnd(providerSubscriptionId, cancel, { fetchImpl = fetch } = {}) {
    await call(`/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, {
      body: { cancel_at_period_end: cancel ? 'true' : 'false' },
      fetchImpl,
    });
  },

  async cancelNow(providerSubscriptionId, { fetchImpl = fetch } = {}) {
    await call(`/v1/subscriptions/${encodeURIComponent(providerSubscriptionId)}`, { method: 'DELETE', fetchImpl, idempotent: false });
  },
};
