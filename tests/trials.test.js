import { describe, it, expect } from 'vitest';
import { endTrialsOnFirstScan } from '../lib/billing-trials.js';

// A tiny in-memory stand-in for the Supabase query builder (only what the trial job uses).
function fakeDb(tables) {
  const inserted = [];
  const from = (name) => {
    let rows = [...(tables[name] || [])];
    const q = {
      select: () => q,
      eq: (k, v) => { rows = rows.filter((r) => r[k] === v); return q; },
      neq: (k, v) => { rows = rows.filter((r) => r[k] !== v); return q; },
      in: (k, list) => { rows = rows.filter((r) => list.includes(r[k])); return q; },
      gte: (k, v) => { rows = rows.filter((r) => r[k] >= v); return q; },
      order: (k, { ascending = true } = {}) => { rows.sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (ascending ? 1 : -1)); return q; },
      limit: (n) => { rows = rows.slice(0, n); return q; },
      maybeSingle: () => Promise.resolve({ data: rows[0] || null, error: null }),
      insert: (row) => { inserted.push({ table: name, row }); return Promise.resolve({ data: null, error: null }); },
      then: (resolve, reject) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    };
    return q;
  };
  return { from, inserted };
}

const fakeProvider = () => {
  const ended = [];
  return { ended, providers: () => ({ isConfigured: () => true, endTrialNow: async (id) => { ended.push(id); } }) };
};

describe('Pro trial ends at the first scan after delivery', () => {
  const base = {
    subscriptions: [
      { id: 's1', business_id: 'b1', provider: 'stripe', provider_subscription_id: 'sub_1', status: 'trialing' },
      { id: 's2', business_id: 'b2', provider: 'stripe', provider_subscription_id: 'sub_2', status: 'trialing' },
      { id: 's3', business_id: 'b3', provider: 'stripe', provider_subscription_id: 'sub_3', status: 'trialing' },
      { id: 's4', business_id: 'b4', provider: 'stripe', provider_subscription_id: 'sub_4', status: 'active' },
    ],
    orders: [
      { business_id: 'b1', status: 'shipped', shipped_at: '2026-12-02T00:00:00Z', created_at: '2026-12-01T00:00:00Z' },
      { business_id: 'b2', status: 'paid', shipped_at: null, created_at: '2026-12-01T00:00:00Z' },
      { business_id: 'b3', status: 'shipped', shipped_at: '2026-12-05T00:00:00Z', created_at: '2026-12-01T00:00:00Z' },
    ],
    plates: [{ id: 'p1', business_id: 'b1' }, { id: 'p2', business_id: 'b2' }, { id: 'p3', business_id: 'b3' }, { id: 'p4', business_id: 'b4' }],
    scans: [
      { plate_id: 'p1', created_at: '2026-12-04T10:00:00Z' }, // after shipping: ends the trial
      { plate_id: 'p2', created_at: '2026-12-01T12:00:00Z' }, // our test before shipping: ignored
      { plate_id: 'p3', created_at: '2026-12-01T12:00:00Z' }, // test before shipping, nothing since
      { plate_id: 'p4', created_at: '2026-12-04T10:00:00Z' },
    ],
  };

  it('charges only locations whose plate was scanned after it was shipped', async () => {
    const db = fakeDb(base);
    const { ended, providers } = fakeProvider();
    const out = await endTrialsOnFirstScan(db, { providers });
    expect(ended).toEqual(['sub_1']);
    expect(out).toMatchObject({ checked: 3, ended: 1, errors: 0 });
    expect(db.inserted[0]).toMatchObject({ table: 'audit_log', row: { action: 'subscription.trial_ended_on_first_scan', entity_id: 's1' } });
  });

  it('uses any scan when the location has no order, and keeps going after an error', async () => {
    const db = fakeDb({ ...base, orders: [] });
    const ended = [];
    const providers = () => ({ endTrialNow: async (id) => { if (id === 'sub_2') throw new Error('stripe down'); ended.push(id); } });
    const out = await endTrialsOnFirstScan(db, { providers });
    expect(ended).toEqual(['sub_1', 'sub_3']);
    expect(out).toMatchObject({ ended: 2, errors: 1 });
  });
});
