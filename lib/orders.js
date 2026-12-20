// Orders placed on the public site (/#checkout) and paid with the payment provider.
// 1. validateOrder() checks what the site sends; POST /api/orders stores a pending order and opens
//    the provider's checkout page.
// 2. When the payment is confirmed (webhook), fulfillOrder() creates the customer, the location and
//    the plates (order_fulfill), links the Pro subscription to the new location, records the
//    payment and emails the customer and the ReviewLah team. Every step is safe to repeat.
import { isValidEmail, isValidPhone, validateReviewUrl } from './validation';
import { notifyAdmin } from './telegram';
import { MAX_PLATES_PER_ORDER, PLATE_PRICE, PRO_PLATE_PRICE, PRO_PRICES, PRO_ORDER_TRIAL_DAYS, PROMO, formatMoney } from './plans';
import { goUrl, siteUrl, supportEmail } from './env';
import { sendEmail } from './email/send';
import { simpleEmail } from './email/layout';

const PLANS = ['basic', 'month', 'year'];

function clean(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : '';
}

function cleanBlock(value, max) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  return text ? text.slice(0, max) : '';
}

/** A Google Maps search for the business: a working destination until the right listing is confirmed. */
export function placeholderReviewUrl(name, address) {
  const query = [name, address].filter(Boolean).join(' ').slice(0, 250);
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export const MY_STATES = ['Johor', 'Kedah', 'Kelantan', 'Melaka', 'Negeri Sembilan', 'Pahang', 'Perak', 'Perlis', 'Pulau Pinang', 'Sabah', 'Sarawak', 'Selangor', 'Terengganu', 'W.P. Kuala Lumpur', 'W.P. Labuan', 'W.P. Putrajaya'];

/** A Malaysian address from the checkout form: null when every field is empty. */
export function cleanAddress(input) {
  if (!input || typeof input !== 'object') return null;
  const a = {
    line1: clean(input.line1, 200),
    line2: clean(input.line2, 200),
    postal_code: clean(input.postal_code, 10),
    city: clean(input.city, 80),
    state: clean(input.state, 40),
  };
  if (!a.line1 && !a.line2 && !a.postal_code && !a.city && !a.state) return null;
  return { ...a, line2: a.line2 || null, country: 'MY' };
}

/** The first missing or wrong part of an address, in words, or '' when it is complete. */
export function addressProblem(a) {
  if (!a?.line1) return 'the street address';
  if (!/^\d{5}$/.test(a.postal_code || '')) return 'a 5-digit postcode';
  if (!a.city) return 'the city';
  if (!MY_STATES.includes(a.state)) return 'the state';
  return '';
}

export function addressText(a) {
  if (!a) return '';
  return [a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' '), a.state].filter(Boolean).join(', ');
}

/** Returns { ok: true, order } (the row to insert) or { ok: false, error, field }. */
export function validateOrder(input) {
  const body = input && typeof input === 'object' ? input : {};
  if (clean(body.website, 200)) return { ok: false, error: 'invalid', field: 'website' }; // honeypot
  const plan = PLANS.includes(body.plan) ? body.plan : null;
  if (!plan) return { ok: false, error: 'Choose Basic or Pro.', field: 'plan' };
  const quantity = Number(body.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_PLATES_PER_ORDER) {
    return { ok: false, error: `Order between 1 and ${MAX_PLATES_PER_ORDER} plates online. For more, contact us.`, field: 'quantity' };
  }
  const businessName = clean(body.businessName, 100);
  if (!businessName) return { ok: false, error: 'Add your business name, as shown on Google.', field: 'businessName' };
  // Current site: the address comes in parts and doubles as the delivery address. An older page
  // still open in a browser sends one line; Stripe then asks for the delivery address.
  const parts = cleanAddress(body.businessAddressParts);
  if (body.businessAddressParts !== undefined) {
    const problem = addressProblem(parts);
    if (problem) return { ok: false, error: `Add ${problem} of your business.`, field: 'businessAddress' };
  }
  const delivery = cleanAddress(body.deliveryAddress);
  if (delivery) {
    const problem = addressProblem(delivery);
    if (problem) return { ok: false, error: `Add ${problem} of the delivery address, or leave all of it empty.`, field: 'deliveryAddress' };
  }
  const businessAddress = parts ? addressText(parts).slice(0, 300) : clean(body.businessAddress, 300);
  const rawLink = clean(body.reviewLink, 600);
  let reviewLink = '';
  if (rawLink) {
    const checked = validateReviewUrl(rawLink);
    if (!checked.ok) return { ok: false, error: checked.error, field: 'reviewLink' };
    reviewLink = checked.url;
  }
  if (!businessAddress && !reviewLink) return { ok: false, error: 'Add the business address or its Google link.', field: 'businessAddress' };
  const email = clean(body.email, 254).toLowerCase();
  if (!isValidEmail(email)) return { ok: false, error: 'Enter a valid email address.', field: 'email' };
  const contactName = clean(body.contactName, 100);
  const phone = clean(body.phone, 30);
  if (parts && !contactName) return { ok: false, error: 'Add your name for the delivery.', field: 'contactName' };
  if (parts && !phone) return { ok: false, error: 'Add a phone number for the courier.', field: 'phone' };
  if (phone && !isValidPhone(phone)) return { ok: false, error: 'Enter a valid phone number.', field: 'phone' };
  const shipTo = delivery || parts;
  return {
    ok: true,
    order: {
      plan,
      quantity,
      email,
      contact_name: contactName || null,
      phone: phone || null,
      business_name: businessName,
      business_address: businessAddress || null,
      review_link: reviewLink || null,
      review_url: reviewLink || placeholderReviewUrl(businessName, businessAddress),
      other_locations: cleanBlock(body.otherLocations, 3000) || null,
      shipping: shipTo ? { name: contactName, address: shipTo } : null,
    },
  };
}

export function orderTotal(plan, quantity) {
  const pro = plan === 'month' || plan === 'year';
  const plates = quantity * (pro ? PRO_PLATE_PRICE : PLATE_PRICE);
  // Paid today: the plates only. Pro (one plan per plate) starts as a trial and is billed from the first scan.
  return { plates, pro: pro ? PRO_PRICES[plan].amount * quantity : 0, today: plates };
}

function planLabel(plan, quantity = 1) {
  if (plan !== 'month' && plan !== 'year') return 'Basic (no subscription)';
  if (quantity <= 1) return `Pro, ${PRO_PRICES[plan].label}`;
  return `Pro × ${quantity}, RM${PRO_PRICES[plan].amount * quantity} / ${plan} (RM${PRO_PRICES[plan].amount} per plate)`;
}

function shippingLines(shipping) {
  const a = shipping?.address || {};
  return [shipping?.name, a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' '), a.state, a.country].filter(Boolean);
}

export function orderEmails(order, result) {
  const codes = result.plate_codes || [];
  const pro = order.plan !== 'basic';
  const login = `${siteUrl()}/login`;
  const customer = {
    to: order.email,
    subject: `Your ReviewLah order for ${order.business_name} is confirmed`,
    ...simpleEmail({
      heading: 'Thank you, your order is confirmed',
      paragraphs: [
        `We received your order for ${order.business_name}: ${order.quantity} review plate${order.quantity > 1 ? 's' : ''}, ${planLabel(order.plan, order.quantity)}.`,
        `Your promo code ${PROMO.code} was applied automatically: ${PROMO.summary}.`,
        order.review_link
          ? 'We now check your Google review page, configure your plate (NFC and QR) and test it before dispatch.'
          : 'We now find and confirm your Google listing (we contact you if anything is unclear), configure your plate (NFC and QR) and test it before dispatch.',
        'Delivery is free in Malaysia and takes 2 to 3 working days after your listing is confirmed. You will receive the tracking details by email.',
        pro
          ? `Your dashboard is ready now. Log in with ${order.email} (no password: we email you a login link). Pro is already on for this location, free until the first scan of your plate (at the latest ${PRO_ORDER_TRIAL_DAYS} days after your order): your Pro billing starts then and renews automatically. You can cancel the renewal at any time from the dashboard.`
          : `Your dashboard is ready now. Log in with ${order.email} (no password: we email you a login link) to see your plate and its scans once it is in place.`,
        pro ? 'With Pro, we connect your Google reviews for you: you will receive an email from Google asking you to approve ReviewLah as a manager of your listing. Just click Approve, and your reviews appear in your dashboard (alerts and AI reply drafts included).' : '',
        'Questions? Just reply to this email.',
      ].filter(Boolean),
      button: { href: login, text: 'Open my dashboard' },
      footer: '30-day money-back guarantee on the plate. Your plate keeps working with or without Pro.',
    }),
  };

  const total = order.amount_cents != null ? formatMoney(order.amount_cents, order.currency || 'MYR') : '';
  const team = supportEmail();
  const adminMail = team ? {
    to: team,
    replyTo: order.email,
    subject: `New order: ${order.business_name} — ${order.quantity} plate${order.quantity > 1 ? 's' : ''}, ${order.plan === 'basic' ? 'Basic' : `Pro ${order.plan === 'year' ? 'yearly' : 'monthly'}`}${total ? ` (${total})` : ''}`,
    ...simpleEmail({
      heading: `New paid order: ${order.business_name}`,
      paragraphs: [
        `Plan: ${planLabel(order.plan, order.quantity)} · Plates: ${order.quantity}${total ? ` · Paid: ${total}` : ''}${result.existing_customer ? ' · Existing customer (new location added)' : ''}`,
        `Customer: ${[order.contact_name, order.email, order.phone].filter(Boolean).join(' · ')}`,
        `Ship to:\n${shippingLines(order.shipping).join('\n') || 'see Stripe'}`,
        `Business address: ${order.business_address || '—'}`,
        order.review_link
          ? `Google link given by the customer: ${order.review_link}`
          : 'No Google link given: the plates point to a Google Maps search for now. Find the listing, then update the review link of the location in the admin before programming.',
        order.other_locations ? `Other locations requested:\n${order.other_locations}` : '',
        `Plates to program:\n${codes.map((c) => `${c}   NFC ${goUrl(c, 'nfc')}   QR ${goUrl(c, 'qr')}`).join('\n')}`,
      ].filter(Boolean),
      button: { href: `${siteUrl()}/admin/orders`, text: 'Open orders in the admin' },
    }),
  } : null;
  return { customer, admin: adminMail };
}

/** True while a location still points to the Google Maps search set at order time (listing not confirmed yet). */
export function isPlaceholderReviewUrl(url) {
  return String(url || '').startsWith('https://www.google.com/maps/search/?api=1&query=');
}

export const COURIERS = ['Pos Laju', 'J&T Express', 'Ninja Van', 'DHL eCommerce', 'City-Link Express', 'GDEX', 'Lalamove', 'Hand delivery'];

/** "J&T Express · 630212345" from the admin form; a link is kept as it is. */
export function trackingText(courier, number) {
  const c = COURIERS.includes(courier) ? courier : '';
  const n = clean(number, 160);
  return [c, n].filter(Boolean).join(' · ').slice(0, 200);
}

/** Email sent to the customer when an order is marked shipped. */
export function shippedEmail(order) {
  const pro = order.plan !== 'basic';
  const tracking = String(order.tracking || '').trim();
  const link = (tracking.match(/https?:\/\/\S+/) || [])[0] || null;
  const plates = `${order.quantity} plate${order.quantity > 1 ? 's' : ''}`;
  return {
    to: order.email,
    subject: `Your ReviewLah ${order.quantity > 1 ? 'plates are' : 'plate is'} on the way`,
    ...simpleEmail({
      heading: `Your ${order.quantity > 1 ? 'plates are' : 'plate is'} on the way`,
      paragraphs: [
        `Good news: your ${plates} for ${order.business_name} ${order.quantity > 1 ? 'have' : 'has'} been configured, tested and shipped.`,
        tracking ? `Tracking: ${tracking}` : 'Delivery usually takes 2 to 3 working days in Malaysia.',
        `When ${order.quantity > 1 ? 'they arrive' : 'it arrives'}:\n1. Place ${order.quantity > 1 ? 'each plate' : 'it'} where customers pay or wait, easy to reach.\n2. Tap ${order.quantity > 1 ? 'each one' : 'it'} once with your phone: your Google review page should open.\n3. Check your dashboard: the scan appears a few seconds later.${pro ? '\n4. If not done yet, approve ReviewLah in the email from Google about your listing: we then connect your reviews for you.' : ''}`,
        pro ? `Your Pro billing starts with the first scan of your plate (at the latest ${PRO_ORDER_TRIAL_DAYS} days after your order), so you do not pay for Pro while the plate is on its way.` : '',
        'Questions? Just reply to this email.',
      ].filter(Boolean),
      button: link ? { href: link, text: 'Track my parcel' } : { href: `${siteUrl()}/dashboard`, text: 'Open my dashboard' },
      footer: '30-day money-back guarantee on the plate. Your plate keeps working with or without Pro.',
    }),
  };
}

/** Sent when the admin has found and set the customer's Google listing. */
export function listingConfirmedEmail(order) {
  const plates = order.quantity > 1 ? 'plates' : 'plate';
  return {
    to: order.email,
    subject: `We found your Google listing — ${order.business_name}`,
    ...simpleEmail({
      heading: 'We found your Google listing',
      paragraphs: [
        `Your ReviewLah ${plates} for ${order.business_name} will open this Google review page:\n${order.review_url}`,
        'Please open it once to check that it is your business. If it is not the right listing, just reply to this email and we fix it before shipping.',
        `Next: we program and test your ${plates}, then ship (2 to 3 working days in Malaysia). You will receive the tracking by email.`,
      ],
      button: { href: order.review_url, text: 'Check my Google page' },
      footer: 'Questions? Just reply to this email.',
    }),
  };
}

/**
 * Applies a confirmed order payment. `event` is the adapter's { kind: 'order', ... } payload.
 * Returns the order_fulfill() result.
 */
export async function fulfillOrder(admin, provider, event) {
  const { data: result, error } = await admin.rpc('order_fulfill', {
    p_order_id: event.order_id,
    p_checkout_id: event.checkout_id,
    p_customer_id: event.customer_id,
    p_subscription_id: event.subscription_id,
    p_payment_id: event.payment_id,
    p_amount_cents: event.amount_cents,
    p_currency: event.currency,
    p_shipping: event.shipping,
    p_phone: event.phone,
  });
  if (error) throw new Error(`order_fulfill: ${error.message}`);
  const businessId = result.business_id;

  // Pro: the subscription exists at the provider since the payment; link it to the new location.
  if (event.subscription_id && businessId) {
    const normalized = await provider.fetchSubscription(event.subscription_id, businessId);
    if (normalized) {
      const applied = await admin.rpc('billing_apply_event', {
        p_provider: provider.name,
        p_event_id: `order:${event.order_id}:subscription:${normalized.status}`,
        p_event_type: 'order.subscription',
        p_payload: { order_id: event.order_id, subscription_id: event.subscription_id },
        p_normalized: normalized,
      });
      if (applied.error) throw new Error(`billing_apply_event: ${applied.error.message}`);
    }
    await provider.tagSubscription(event.subscription_id, { business_id: businessId, order_id: event.order_id })
      .catch((e) => console.error('[orders] subscription not tagged', e?.message));
  }

  // The first payment: the plates (Pro is a trial until the first scan, then billed by the provider).
  if (event.payment_id) {
    const { plates, pro } = orderTotal(result.plan, (result.plate_codes || []).length || 1);
    const paid = await admin.rpc('billing_apply_event', {
      p_provider: provider.name,
      p_event_id: `order:${event.order_id}:payment`,
      p_event_type: 'order.payment',
      p_payload: { order_id: event.order_id, payment_id: event.payment_id },
      p_normalized: {
        kind: 'payment',
        provider_payment_id: event.payment_id,
        provider_subscription_id: event.subscription_id || null,
        business_id: businessId,
        status: 'succeeded',
        amount_cents: event.amount_cents ?? plates * 100,
        currency: event.currency || 'MYR',
        paid_at: event.occurred_at,
        invoice_url: null,
        description: `ReviewLah order — ${(result.plate_codes || []).length} plate(s)${pro ? ' (Pro starts at the first scan)' : ''}`,
      },
    });
    if (paid.error) throw new Error(`billing_apply_event: ${paid.error.message}`);
  }

  if (result.first) {
    const { data: order } = await admin.from('orders').select('*').eq('id', event.order_id).maybeSingle();
    if (order) {
      await notifyAdmin(`🛒 New order paid: ${order.business_name}, ${order.quantity} plate${order.quantity > 1 ? 's' : ''}, ${order.plan === 'basic' ? 'Basic' : `Pro ${order.plan === 'year' ? 'yearly' : 'monthly'}`}.${isPlaceholderReviewUrl(order.review_url) ? ' Google listing to confirm.' : ''}\n${order.contact_name || ''} ${order.phone || ''} ${order.email}\nhttps://www.reviewlah.my/admin/orders`, { admin });
      const mails = orderEmails(order, result);
      for (const [kind, mail] of [['order_confirmed', mails.customer], ['order_admin', mails.admin]]) {
        if (!mail) continue;
        const sent = await sendEmail({ ...mail, idempotencyKey: `${kind}-${order.id}` });
        if (!sent.skipped) {
          await admin.from('email_log').insert({
            company_id: result.company_id, kind, period: '', to_email: mail.to,
            status: sent.ok ? 'sent' : 'failed', provider_id: sent.ok ? sent.id : null, error: sent.ok ? null : String(sent.error || '').slice(0, 300),
          });
        }
      }
    }
  }
  return result;
}
