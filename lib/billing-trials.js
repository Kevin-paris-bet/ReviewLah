// Pro ordered with a plate starts as a trial: the customer does not pay for Pro while the plate is
// being prepared and shipped. The daily job ends the trial as soon as one of the location's plates
// has been scanned (the plate is in place), which charges the first period. Without any scan the
// provider ends the trial itself after PRO_ORDER_TRIAL_DAYS days.
import { providerByName } from './payments/index.js';
import { firstScanAt } from './review-data.js';
import { notifyAdmin } from './telegram.js';

/** Returns { checked, ended, errors }. Safe to run several times a day. */
export async function endTrialsOnFirstScan(admin, { deadline = Date.now() + 20000, providers = providerByName } = {}) {
  const out = { checked: 0, ended: 0, errors: 0 };
  const { data: subs, error } = await admin.from('subscriptions')
    .select('id,business_id,provider,provider_subscription_id')
    .eq('status', 'trialing')
    .neq('provider', 'manual')
    .limit(200);
  if (error) return { ...out, error: error.message };
  for (const sub of subs || []) {
    if (Date.now() > deadline) break;
    if (!sub.provider_subscription_id || !sub.business_id) continue;
    const adapter = providers(sub.provider);
    if (!adapter?.endTrialNow || (adapter.isConfigured && !adapter.isConfigured())) continue;
    out.checked += 1;
    try {
      // Scans made before the parcel left (our own test of the plate) do not count.
      const { data: orders } = await admin.from('orders').select('status,shipped_at')
        .eq('business_id', sub.business_id).neq('status', 'canceled').order('created_at', { ascending: false }).limit(1);
      const order = orders?.[0] || null;
      if (order && (order.status !== 'shipped' || !order.shipped_at)) continue;
      const { data: plates } = await admin.from('plates').select('id').eq('business_id', sub.business_id);
      const first = await firstScanAt(admin, (plates || []).map((p) => p.id), { since: order?.shipped_at || null });
      if (!first) continue;
      await adapter.endTrialNow(sub.provider_subscription_id);
      out.ended += 1;
      const { data: business } = await admin.from('businesses').select('name').eq('id', sub.business_id).maybeSingle();
      await notifyAdmin(`💳 Pro billing started for ${business?.name || 'a location'}: its plate was scanned after delivery.`, { admin });
      await admin.from('audit_log').insert({ actor_id: null, action: 'subscription.trial_ended_on_first_scan', entity: 'subscription', entity_id: sub.id, detail: { first_scan_at: first } })
        .then(() => null, () => null);
    } catch (e) {
      out.errors += 1;
      console.error('[trials] could not end trial', sub.id, e?.message);
    }
  }
  return out;
}
