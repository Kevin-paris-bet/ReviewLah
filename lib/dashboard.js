// Data loading shared by the dashboard layout and pages. One database call per request
// (dashboard_bootstrap), de-duplicated with React cache.
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { createClient } from './supabase/server';
import { klDateKey, addDays } from './time';

/** PostgREST answer when a function does not exist yet (migration not applied). */
export function isMissingFunction(error) {
  return Boolean(error) && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message || ''));
}

export const getSession = cache(async () => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return { supabase, user: data?.user || null };
});

export const loadDashboard = cache(async () => {
  const { supabase, user } = await getSession();
  if (!user) redirect('/login');
  // An admin can open a customer's dashboard, read-only ("View as customer" in /admin).
  const viewAs = await viewingCompanyId();
  if (viewAs) {
    const { data: admin } = await supabase.rpc('is_admin');
    if (admin === true) {
      const view = await loadCustomerView(supabase, viewAs);
      if (view) return shape(view, { supabase, user: { ...user, email: view.companies[0]?.owner_email || user.email }, viewing: { companyId: viewAs, name: view.companies[0]?.name || '' } });
    }
  }
  const { data, error } = await supabase.rpc('dashboard_bootstrap');
  if (error) {
    if (isMissingFunction(error)) redirect('/pending');
    throw new Error(`dashboard_bootstrap: ${error.message}`);
  }
  return shape(data, { supabase, user, viewing: null });
});

function shape(data, { supabase, user, viewing }) {
  const businesses = data.businesses || [];
  const companies = data.companies || [];
  const plates = businesses.flatMap((b) => b.plates.map((p) => ({ ...p, business_id: b.id, business_name: b.name })));
  return {
    supabase,
    user,
    viewing,
    today: data.today,
    isAdmin: Boolean(data.is_admin),
    companies,
    company: companies[0] || null,
    businesses,
    plates,
    proBusinesses: businesses.filter((b) => b.is_pro),
    totalScans: businesses.reduce((sum, b) => sum + (Number(b.total_scans) || 0), 0),
    lastScanAt: businesses.map((b) => b.last_scan_at).filter(Boolean).sort().at(-1) || null,
  };
}

export const VIEW_COOKIE = 'rl_view_as';

/** The customer an admin is viewing, from the read-only view cookie (any value is re-checked). */
export async function viewingCompanyId() {
  const store = await cookies();
  const value = store.get(VIEW_COOKIE)?.value || '';
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

const klStart = (key) => new Date(Date.parse(`${key}T00:00:00Z`) - 8 * 3600 * 1000).toISOString();

/**
 * The same data as dashboard_bootstrap(), for one customer, read with the admin's own access
 * (every table and stats function lets an admin read). Null when the customer does not exist.
 */
export async function loadCustomerView(supabase, companyId) {
  const { data: company } = await supabase.from('companies')
    .select('id,name,owner_email,contact_name,phone,whatsapp,email_monthly_summary,email_review_alerts')
    .eq('id', companyId).maybeSingle();
  if (!company) return null;
  const today = klDateKey();
  const { data: rows } = await supabase.from('businesses')
    .select('id,company_id,name,address,review_url,slug,created_at').eq('company_id', companyId).order('created_at');
  const ids = (rows || []).map((b) => b.id);
  const [subs, plateRows] = ids.length
    ? await Promise.all([
      supabase.from('subscriptions').select('id,business_id,status,billing_interval,provider,current_period_end,cancel_at_period_end,canceled_at,created_at').in('business_id', ids).neq('status', 'incomplete'),
      supabase.from('plates').select('id,business_id,code,label,active,destination_url,total_scans,last_scan_at,created_at').in('business_id', ids).order('created_at'),
    ])
    : [{ data: [] }, { data: [] }];
  const live = (s) => ['trialing', 'active', 'past_due'].includes(s.status);
  const t = { d7: klStart(addDays(today, -6)), d14: klStart(addDays(today, -13)), d30: klStart(addDays(today, -29)), d60: klStart(addDays(today, -59)) };
  const businesses = [];
  for (const b of rows || []) {
    const plates = (plateRows.data || []).filter((p) => p.business_id === b.id).map(({ business_id, ...p }) => p);
    const sub = (subs.data || []).filter((s) => s.business_id === b.id)
      .sort((x, y) => (live(y) - live(x)) || String(y.created_at).localeCompare(String(x.created_at)))[0] || null;
    const { data: isPro } = await supabase.rpc('business_is_pro', { p_business_id: b.id });
    let recent = null;
    const plateIds = plates.map((p) => p.id);
    if (isPro && plateIds.length) {
      const count = async (from, to) => {
        let q = supabase.from('scans').select('id', { count: 'exact', head: true }).in('plate_id', plateIds).gte('created_at', from);
        if (to) q = q.lt('created_at', to);
        const { count: n } = await q;
        return n || 0;
      };
      const [d7, d7Prev, d30, d30Prev] = await Promise.all([count(t.d7), count(t.d14, t.d7), count(t.d30), count(t.d60, t.d30)]);
      recent = { d7, d7_prev: d7Prev, d30, d30_prev: d30Prev };
    } else if (isPro) {
      recent = { d7: 0, d7_prev: 0, d30: 0, d30_prev: 0 };
    }
    businesses.push({
      id: b.id, company_id: b.company_id, name: b.name, address: b.address, review_url: b.review_url, slug: b.slug,
      is_pro: isPro === true,
      subscription: sub ? { id: sub.id, status: sub.status, billing_interval: sub.billing_interval, provider: sub.provider, current_period_end: sub.current_period_end, cancel_at_period_end: sub.cancel_at_period_end, canceled_at: sub.canceled_at } : null,
      total_scans: plates.reduce((n, p) => n + (Number(p.total_scans) || 0), 0),
      last_scan_at: plates.map((p) => p.last_scan_at).filter(Boolean).sort().at(-1) || null,
      plates,
      recent,
    });
  }
  return { today, is_admin: true, companies: [company], businesses };
}

/** The location matching ?location=…, or the first one (Pro locations first when wantPro). */
export function pickBusiness(data, id, { wantPro = false } = {}) {
  const list = data.businesses;
  if (id) {
    const found = list.find((b) => b.id === id);
    if (found) return found;
  }
  if (wantPro) return data.proBusinesses[0] || list[0] || null;
  return list[0] || null;
}

export function plateName(plate) {
  return plate.label ? `${plate.label} (${plate.code})` : `Plate ${plate.code}`;
}

/** Message code carried by a database error raised by our SQL functions. */
export function errorCode(error, fallback = 'failed') {
  const text = `${error?.message || ''} ${error?.details || ''}`;
  const match = /\b(not_allowed|not_authenticated|pro_required|invalid_review_url|invalid_name|invalid_phone|invalid_links|invalid_message|too_many_requests|invalid_interval|invalid_provider|already_subscribed|not_active|managed_by_support|provider_subscription_exists|not_found|invalid_email|email_in_use|plate_has_scans|reply_empty|reply_long|confirm_mismatch|has_paid_subscription)\b/.exec(text);
  return match ? match[1] : fallback;
}
