// The money figures of the admin overview: what came in this month, what recurs, what is waiting.
import { PRO_PRICES } from './plans.js';
import { klParts } from './time.js';

/** Start of the current month in Kuala Lumpur, as an ISO instant. */
export function klMonthStart(date = new Date()) {
  const { year, month } = klParts(date);
  return new Date(Date.UTC(year, month - 1, 1) - 8 * 3600 * 1000).toISOString();
}

/**
 * subscriptions: rows with status, billing_interval, provider, cancel_at_period_end.
 * payments: rows with status, amount_cents, paid_at. orders: rows with status.
 * plateCounts: { business_id: number of plates }, because Pro is billed per plate (1 when unknown).
 * Returns amounts in cents (sen) and counts.
 */
export function summarizeMoney({ subscriptions = [], payments = [], orders = [], plateCounts = {} }, monthStart) {
  // Paying Pro: active or retrying a failed payment, billed by the payment provider (not manual gifts).
  const paying = subscriptions.filter((s) => ['active', 'past_due'].includes(s.status) && s.provider !== 'manual');
  const monthly = paying.reduce((sum, s) => sum + Math.max(1, plateCounts[s.business_id] || 0) * (s.billing_interval === 'year' ? (PRO_PRICES.year.amount * 100) / 12 : PRO_PRICES.month.amount * 100), 0);
  const received = payments
    .filter((p) => p.status === 'succeeded' && p.paid_at && new Date(p.paid_at) >= new Date(monthStart))
    .reduce((sum, p) => sum + Number(p.amount_cents || 0), 0);
  return {
    receivedCents: received,
    recurringCents: Math.round(monthly),
    paying: paying.length,
    trialing: subscriptions.filter((s) => s.status === 'trialing').length,
    renewalCancelled: paying.filter((s) => s.cancel_at_period_end).length,
    toShip: orders.filter((o) => o.status === 'paid').length,
  };
}

export async function loadMoney(supabase, date = new Date()) {
  const monthStart = klMonthStart(date);
  const [subs, pays, ords] = await Promise.all([
    supabase.from('subscriptions').select('business_id,status,billing_interval,provider,cancel_at_period_end').in('status', ['trialing', 'active', 'past_due']),
    supabase.from('payments').select('status,amount_cents,paid_at').eq('status', 'succeeded').gte('paid_at', monthStart),
    supabase.from('orders').select('status').eq('status', 'paid'),
  ]);
  const ids = [...new Set((subs.data || []).map((s) => s.business_id).filter(Boolean))];
  const plates = ids.length ? await supabase.from('plates').select('business_id').in('business_id', ids) : { data: [] };
  const plateCounts = {};
  for (const p of plates.data || []) plateCounts[p.business_id] = (plateCounts[p.business_id] || 0) + 1;
  return summarizeMoney({ subscriptions: subs.data || [], payments: pays.data || [], orders: ords.data || [], plateCounts }, monthStart);
}
