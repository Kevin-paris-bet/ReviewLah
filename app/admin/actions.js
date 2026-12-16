'use server';
// Admin actions. Every database function called here checks public.is_admin() itself, and direct
// table writes are limited to admins by row level security: a non-admin calling these gets nothing.
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { revalidatePath, revalidateTag } from 'next/cache';
import { errorCode, isMissingFunction } from '../../lib/dashboard';
import { validateReviewUrl, isValidEmail, isUuid, isDateKey } from '../../lib/validation';
import { session, go, text } from '../../lib/action-helpers';
import { adminClient } from '../../lib/supabase/admin';
import { providerByName } from '../../lib/payments';
import { sendMonthlySummaries } from '../../lib/email/summaries';
import { sendEmail } from '../../lib/email/send';
import { shippedEmail, trackingText, listingConfirmedEmail } from '../../lib/orders';
import { previousMonthKey } from '../../lib/time';
import { agencyConnections } from '../../lib/google/agency';
import { accessTokenFor, syncCompany } from '../../lib/google/sync';
import { listLocations } from '../../lib/google/api';
import { notifyAdmin, saveTelegramChat, sendTelegram } from '../../lib/telegram';
import { customerEmailCatalog, catalogIndexEmail } from '../../lib/email/catalog';
import { siteUrl, legalEntity } from '../../lib/env';

const customerPath = (id) => `/admin/customers/${id}`;
const VIEW_COOKIE = 'rl_view_as';

// Opens a customer's dashboard as they see it. Read-only: the dashboard's actions refuse to run
// while this cookie is set (lib/action-helpers.js customerSession), and it expires after 2 hours.
export async function viewAsCustomer(formData) {
  const { supabase } = await session();
  const { data: admin } = await supabase.rpc('is_admin');
  if (admin !== true) go('/dashboard', 'error', 'not_allowed');
  const companyId = text(formData, 'company_id', 40);
  if (!isUuid(companyId)) go('/admin/customers', 'error', 'invalid');
  const store = await cookies();
  store.set(VIEW_COOKIE, companyId, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 2 * 3600 });
  redirect('/dashboard');
}

// Deletes a customer (test accounts, mistakes). The admin types the customer name to confirm.
export async function deleteCustomer(formData) {
  const { supabase } = await session();
  const id = text(formData, 'company_id', 40);
  if (!isUuid(id)) redirect('/admin/customers');
  const { error } = await supabase.rpc('admin_delete_customer', { p_company_id: id, p_confirm: text(formData, 'confirm', 100) });
  if (error) go(customerPath(id), 'error', isMissingFunction(error) ? 'needs_migration' : errorCode(error));
  revalidatePath('/admin', 'layout');
  go('/admin/customers', 'ok', 'customer_deleted');
}

// Links a customer's Pro location to a listing managed by ReviewLah's Google account. The listing
// is looked up again at Google: an id sent by the browser is never trusted.
export async function adminLinkListing(formData) {
  const { supabase } = await session();
  const back = '/admin/google';
  const { data: isAdminUser } = await supabase.rpc('is_admin');
  if (isAdminUser !== true) go('/dashboard', 'error', 'not_allowed');
  const admin = adminClient();
  if (!admin) go(back, 'error', 'config');
  const businessId = text(formData, 'business_id', 40);
  const [connectionId, accountName, locationName] = text(formData, 'listing', 300).split('|');
  if (!isUuid(businessId) || !isUuid(connectionId || '')) go(back, 'error', 'not_found');
  const connections = await agencyConnections(admin);
  const connection = connections.find((c) => c.id === connectionId && c.status === 'active');
  if (!connection) go(back, 'error', 'not_allowed');
  const token = await accessTokenFor(admin, connection);
  if (!token) go(back, 'error', 'google_failed');
  let listing;
  try {
    listing = (await listLocations(token, accountName || '')).find((l) => l.locationName === locationName);
  } catch {
    go(back, 'error', 'google_failed');
  }
  if (!listing) go(back, 'error', 'not_found');
  const { error } = await admin.rpc('google_link_location_agency', {
    p_business_id: businessId, p_connection_id: connection.id, p_account_name: listing.accountName, p_location_name: listing.locationName,
    p_title: listing.title, p_address: listing.address, p_place_id: listing.placeId,
  });
  if (error) go(back, 'error', isMissingFunction(error) ? 'needs_migration' : errorCode(error));
  const { data: business } = await admin.from('businesses').select('company_id').eq('id', businessId).maybeSingle();
  if (business) await syncCompany(admin, business.company_id, { businessId, full: true, alert: false, deadline: Date.now() + 20000 }).catch(() => {});
  revalidatePath('/admin', 'layout');
  revalidatePath('/dashboard', 'layout');
  go(back, 'ok', 'linked');
}

export async function adminUnlinkListing(formData) {
  const { supabase } = await session();
  const businessId = text(formData, 'business_id', 40);
  if (!isUuid(businessId)) redirect('/admin/google');
  const { error } = await supabase.rpc('google_unlink_location', { p_business_id: businessId });
  if (error) go('/admin/google', 'error', errorCode(error));
  revalidatePath('/admin', 'layout');
  revalidatePath('/dashboard', 'layout');
  go('/admin/google', 'ok', 'unlinked');
}

export async function telegramUseChat(formData) {
  const { supabase } = await session();
  const { data: isAdminUser } = await supabase.rpc('is_admin');
  if (isAdminUser !== true) go('/dashboard', 'error', 'not_allowed');
  const admin = adminClient();
  const id = Number(text(formData, 'chat_id', 30));
  if (!admin || !Number.isSafeInteger(id)) go('/admin/system', 'error', 'invalid');
  const { error } = await saveTelegramChat(admin, { id, name: text(formData, 'chat_name', 120) });
  if (error) go('/admin/system', 'error', isMissingFunction(error) || /app_settings/.test(error.message) ? 'needs_migration' : 'invalid');
  const sent = await sendTelegram(id, '✅ ReviewLah alerts are on. You will receive orders, support messages and billing alerts here.');
  go('/admin/system', sent.ok ? 'ok' : 'error', sent.ok ? 'telegram_on' : 'telegram_failed');
}

export async function telegramTest() {
  const { supabase } = await session();
  const { data: isAdminUser } = await supabase.rpc('is_admin');
  if (isAdminUser !== true) go('/dashboard', 'error', 'not_allowed');
  const sent = await notifyAdmin('🔔 Test alert from ReviewLah admin.');
  go('/admin/system', sent.ok ? 'ok' : 'error', sent.ok ? 'telegram_test' : 'telegram_failed');
}

// Sends the admin every email a customer can receive (example data), plus a real login email.
export async function sendEmailCatalog() {
  const { supabase, user } = await session();
  const { data: isAdminUser } = await supabase.rpc('is_admin');
  if (isAdminUser !== true) go('/dashboard', 'error', 'not_allowed');
  const to = user.email;
  const list = customerEmailCatalog({ siteUrl: siteUrl(), legalName: legalEntity().name });
  const index = catalogIndexEmail(list);
  let sent = 0;
  const first = await sendEmail({ to, ...index });
  if (first.skipped) go('/admin/system', 'error', 'config');
  if (first.ok) sent += 1;
  for (let i = 0; i < list.length; i += 1) {
    await new Promise((r) => setTimeout(r, 700)); // Resend: at most 2 emails per second
    const [label, message] = list[i];
    const r = await sendEmail({ to, subject: `[Preview ${i + 1}/${list.length} · ${label}] ${message.subject}`, html: message.html, text: message.text });
    if (r.ok) sent += 1;
  }
  await supabase.auth.signInWithOtp({ email: to, options: { emailRedirectTo: `${siteUrl()}/auth/callback`, shouldCreateUser: false } }).catch(() => null);
  go('/admin/system', sent === list.length + 1 ? 'ok' : 'error', sent === list.length + 1 ? 'catalog_sent' : 'catalog_partial');
}

export async function exitCustomerView() {
  const store = await cookies();
  const id = store.get(VIEW_COOKIE)?.value || '';
  store.delete(VIEW_COOKIE);
  redirect(isUuid(id) ? customerPath(id) : '/admin/customers');
}

async function refreshPlates(supabase, businessId) {
  const { data } = await supabase.from('plates').select('code').eq('business_id', businessId);
  for (const plate of data || []) revalidateTag(`plate:${plate.code}`, 'max');
}

// Company + location + plates (+ Pro) in one go. With company_id, adds a location to that customer.
export async function createBundle(formData) {
  const { supabase } = await session();
  const companyId = text(formData, 'company_id', 40);
  const back = isUuid(companyId) ? customerPath(companyId) : '/admin';
  const email = text(formData, 'owner_email', 254).toLowerCase();
  const check = validateReviewUrl(formData.get('review_url'));
  if (!check.ok) go(back, 'error', 'invalid_review_url');
  if (email && !isValidEmail(email)) go(back, 'error', 'invalid_email');
  const until = text(formData, 'pro_until', 10);
  const { data, error } = await supabase.rpc('admin_create_bundle', {
    p_company_name: text(formData, 'company_name', 100),
    p_owner_email: email || null,
    p_contact_name: text(formData, 'contact_name', 100) || null,
    p_phone: text(formData, 'phone', 30) || null,
    p_business_name: text(formData, 'business_name', 100),
    p_address: text(formData, 'address', 200) || null,
    p_review_url: check.url,
    p_plate_count: Math.max(0, Math.min(50, Number(formData.get('plate_count')) || 0)),
    p_plate_label: text(formData, 'plate_label', 40) || null,
    p_pro: formData.get('pro') === 'on',
    p_pro_until: isDateKey(until) ? until : null,
    p_company_id: isUuid(companyId) ? companyId : null,
  });
  if (error) go(back, 'error', errorCode(error));
  revalidatePath('/admin', 'layout');
  const codes = (data.plates || []).map((p) => p.code).join(',');
  redirect(`${customerPath(data.company_id)}?ok=created${codes ? `&new=${codes}` : ''}`);
}

export async function addPlates(formData) {
  const { supabase } = await session();
  const companyId = text(formData, 'company_id', 40);
  const businessId = text(formData, 'business_id', 40);
  const back = customerPath(companyId);
  if (!isUuid(companyId) || !isUuid(businessId)) redirect('/admin/customers');
  const { data, error } = await supabase.rpc('admin_add_plates', {
    p_business_id: businessId, p_count: Math.max(1, Math.min(50, Number(formData.get('count')) || 1)), p_label: text(formData, 'label', 40) || null,
  });
  if (error) go(back, 'error', errorCode(error));
  revalidatePath('/admin', 'layout');
  redirect(`${back}?ok=created&new=${(data.plates || []).map((p) => p.code).join(',')}`);
}

export async function setPro(formData) {
  const { supabase } = await session();
  const companyId = text(formData, 'company_id', 40);
  const businessId = text(formData, 'business_id', 40);
  const back = isUuid(companyId) ? customerPath(companyId) : '/admin/subscriptions';
  if (!isUuid(businessId)) redirect(back);
  const enabled = formData.get('enabled') === 'true';
  const until = text(formData, 'until', 10);
  const { error } = await supabase.rpc('admin_set_pro', { p_business_id: businessId, p_enabled: enabled, p_until: enabled && isDateKey(until) ? until : null });
  if (error) go(back, 'error', errorCode(error));
  revalidatePath('/admin', 'layout');
  go(back, 'ok', enabled ? 'pro_on' : 'pro_off');
}

// Paid subscription: stop or resume the renewal at the provider, or end it at once.
export async function manageSubscription(formData) {
  const { supabase } = await session();
  const companyId = text(formData, 'company_id', 40);
  const id = text(formData, 'subscription_id', 40);
  const mode = text(formData, 'mode', 10); // cancel | resume | end
  const back = isUuid(companyId) ? customerPath(companyId) : '/admin/subscriptions';
  if (!isUuid(id)) redirect(back);
  const { data: admin } = await supabase.rpc('is_admin');
  if (admin !== true) go(back, 'error', 'not_allowed');
  const { data: sub } = await supabase.from('subscriptions').select('id,provider,provider_subscription_id').eq('id', id).maybeSingle();
  const provider = providerByName(sub?.provider);
  if (!sub || !provider || !sub.provider_subscription_id) go(back, 'error', 'not_found');
  try {
    if (mode === 'end') await provider.cancelNow(sub.provider_subscription_id);
    else await provider.setCancelAtPeriodEnd(sub.provider_subscription_id, mode === 'cancel');
  } catch (e) {
    console.error('[admin] subscription change failed', e?.message);
    go(back, 'error', 'provider_unreachable');
  }
  if (mode !== 'end') {
    const { error } = await supabase.rpc('billing_set_cancel', { p_subscription_id: id, p_cancel: mode === 'cancel' });
    if (error) go(back, 'error', errorCode(error));
  }
  revalidatePath('/admin', 'layout');
  go(back, 'ok', mode === 'resume' ? 'resume' : mode === 'end' ? 'saved' : 'cancel');
}

export async function updateCompany(formData) {
  const { supabase } = await session();
  const id = text(formData, 'company_id', 40);
  if (!isUuid(id)) redirect('/admin/customers');
  const back = customerPath(id);
  const { error } = await supabase.rpc('update_my_account', {
    p_company_id: id,
    p_name: text(formData, 'name', 100),
    p_contact_name: text(formData, 'contact_name', 100),
    p_phone: text(formData, 'phone', 30),
    p_whatsapp: text(formData, 'whatsapp', 30),
    p_email_monthly_summary: null,
    p_email_review_alerts: null,
  });
  if (error) go(back, 'error', errorCode(error));
  const notes = await supabase.from('companies').update({ admin_notes: text(formData, 'admin_notes', 2000) || null }).eq('id', id);
  if (notes.error) go(back, 'error', 'failed');
  revalidatePath('/admin', 'layout');
  go(back, 'ok', 'saved');
}

export async function setCompanyEmail(formData) {
  const { supabase } = await session();
  const id = text(formData, 'company_id', 40);
  if (!isUuid(id)) redirect('/admin/customers');
  const back = customerPath(id);
  const email = text(formData, 'email', 254).toLowerCase();
  if (email && !isValidEmail(email)) go(back, 'error', 'invalid_email');
  const { error } = await supabase.rpc('admin_set_company_email', { p_company_id: id, p_email: email || null });
  if (error) go(back, 'error', errorCode(error));
  revalidatePath('/admin', 'layout');
  go(back, 'ok', 'saved');
}

export async function updateLocation(formData) {
  const { supabase } = await session();
  const companyId = text(formData, 'company_id', 40);
  const businessId = text(formData, 'business_id', 40);
  if (!isUuid(companyId) || !isUuid(businessId)) redirect('/admin/customers');
  const back = customerPath(companyId);
  const details = await supabase.rpc('update_business_details', { p_business_id: businessId, p_name: text(formData, 'name', 100), p_address: text(formData, 'address', 200) });
  if (details.error) go(back, 'error', errorCode(details.error));
  const url = text(formData, 'review_url', 600);
  if (url && url !== text(formData, 'current_review_url', 600)) {
    const check = validateReviewUrl(url);
    if (!check.ok) go(back, 'error', 'invalid_review_url');
    const { error } = await supabase.rpc('update_business_review_url', { p_business_id: businessId, p_url: check.url });
    if (error) go(back, 'error', errorCode(error));
    await refreshPlates(supabase, businessId);
  }
  revalidatePath('/admin', 'layout');
  go(back, 'ok', 'saved');
}

export async function updatePlate(formData) {
  const { supabase } = await session();
  const companyId = text(formData, 'company_id', 40);
  const plateId = text(formData, 'plate_id', 40);
  const back = isUuid(companyId) ? customerPath(companyId) : '/admin/plates';
  if (!isUuid(plateId)) redirect(back);
  const mode = text(formData, 'mode', 10); // label | pause | resume | move | delete
  let result = { error: null };
  if (mode === 'label') result = await supabase.rpc('update_plate_label', { p_plate_id: plateId, p_label: text(formData, 'label', 40) });
  else if (mode === 'pause' || mode === 'resume') {
    result = await supabase.from('plates').update({ active: mode === 'resume' }).eq('id', plateId).select('code');
    if (!result.error && !(result.data || []).length) result = { error: { message: 'not_allowed' } };
    for (const plate of result.data || []) revalidateTag(`plate:${plate.code}`, 'max');
  } else if (mode === 'move') {
    const target = text(formData, 'target_business_id', 40);
    if (!isUuid(target)) go(back, 'error', 'not_found');
    result = await supabase.rpc('admin_move_plate', { p_plate_id: plateId, p_business_id: target });
    if (!result.error) await refreshPlates(supabase, target);
  } else if (mode === 'delete') result = await supabase.rpc('admin_delete_plate', { p_plate_id: plateId });
  if (result.error) go(back, 'error', errorCode(result.error));
  revalidatePath('/admin', 'layout');
  go(back, 'ok', mode === 'move' ? 'moved' : mode === 'delete' ? 'deleted' : 'saved');
}

export async function closeSupportRequest(formData) {
  const { supabase } = await session();
  const id = text(formData, 'id', 40);
  if (!isUuid(id)) redirect('/admin/support');
  const { error } = await supabase.from('support_requests').update({ status: formData.get('reopen') ? 'open' : 'closed' }).eq('id', id);
  if (error) go('/admin/support', 'error', 'failed');
  revalidatePath('/admin', 'layout');
  go('/admin/support', 'ok', formData.get('reopen') ? 'saved' : 'closed');
}

// Sends last month's summary of one customer to the admin's own inbox (a test, never logged as sent).
export async function sendTestSummary(formData) {
  const { supabase, user } = await session();
  const id = text(formData, 'company_id', 40);
  if (!isUuid(id)) redirect('/admin/customers');
  const back = customerPath(id);
  const { data: isAdmin } = await supabase.rpc('is_admin');
  if (isAdmin !== true) go(back, 'error', 'not_allowed');
  const admin = adminClient();
  if (!admin) go(back, 'error', 'config');
  const result = await sendMonthlySummaries(admin, { month: previousMonthKey(), companyId: id, force: true, to: user.email });
  if (result.sent > 0) go(back, 'ok', 'sent');
  redirect(`${back}?error=failed&detail=${encodeURIComponent(result.skipped || result.error || (result.candidates === 0 ? 'No Pro location for this customer last month, or the monthly summary is switched off.' : 'The email could not be sent.'))}`);
}

// Runs the daily maintenance now (same as the scheduled job, without the monthly email).
export async function runMaintenance() {
  const { supabase } = await session();
  const back = '/admin/system';
  const { data: isAdmin } = await supabase.rpc('is_admin');
  if (isAdmin !== true) go(back, 'error', 'not_allowed');
  const admin = adminClient();
  if (!admin) go(back, 'error', 'config');
  const { error } = await admin.rpc('maintenance_daily');
  if (error) go(back, 'error', 'failed');
  revalidatePath('/admin', 'layout');
  go(back, 'ok', 'saved');
}

// Marks a paid order shipped (with an optional tracking number), or moves it back to "to ship".
// The admin found the customer's Google listing: every plate of the location now opens it, and
// the customer gets an email to check that it is the right business.
export async function confirmListing(formData) {
  const { supabase } = await session();
  const id = text(formData, 'order_id', 40);
  if (!isUuid(id)) redirect('/admin/orders');
  const { data: order } = await supabase.from('orders').select('id,status,email,contact_name,business_name,business_id,company_id,quantity,plan').eq('id', id).maybeSingle();
  const back = order?.status === 'shipped' ? '/admin/orders?show=shipped' : '/admin/orders';
  if (!order?.business_id) go(back, 'error', 'not_found');
  const check = validateReviewUrl(text(formData, 'review_url', 600));
  if (!check.ok) go(back, 'error', 'invalid_review_url');
  const { error } = await supabase.rpc('update_business_review_url', { p_business_id: order.business_id, p_url: check.url });
  if (error) go(back, 'error', errorCode(error));
  await refreshPlates(supabase, order.business_id);
  const admin = adminClient();
  if (admin) await admin.from('orders').update({ review_link: check.url, review_url: check.url }).eq('id', id);
  if (order.email) {
    const sent = await sendEmail({ ...listingConfirmedEmail({ ...order, review_url: check.url }), idempotencyKey: `listing-confirmed-${id}-${check.url.length}` });
    if (admin && !sent.skipped) {
      await admin.from('email_log').insert({
        company_id: order.company_id, kind: 'listing_confirmed', period: id, to_email: order.email,
        status: sent.ok ? 'sent' : 'failed', provider_id: sent.ok ? sent.id : null, error: sent.ok ? null : String(sent.error || '').slice(0, 300),
      }).then(() => null, () => null);
    }
  }
  revalidatePath('/admin', 'layout');
  go(back, 'ok', 'listing_confirmed');
}

export async function setOrderShipped(formData) {
  const { supabase } = await session();
  const id = text(formData, 'order_id', 40);
  const shipped = formData.get('shipped') === 'true';
  if (!isUuid(id)) redirect('/admin/orders');
  const tracking = trackingText(text(formData, 'courier', 40), text(formData, 'tracking', 160)) || null;
  const { data: before } = await supabase.from('orders').select('id,status,email,plan,quantity,business_name,company_id').eq('id', id).maybeSingle();
  const { error } = await supabase.rpc('admin_order_set_shipped', { p_order_id: id, p_shipped: shipped, p_tracking: tracking });
  if (error) go('/admin/orders', 'error', errorCode(error));
  // First time an order is marked shipped: the customer gets the tracking details by email.
  let mailed = false;
  if (shipped && before?.status === 'paid' && before.email) {
    const message = shippedEmail({ ...before, tracking });
    const sent = await sendEmail({ ...message, idempotencyKey: `order-shipped-${id}` });
    mailed = Boolean(sent.ok);
    const admin = adminClient();
    if (admin && !sent.skipped) {
      await admin.from('email_log').insert({
        company_id: before.company_id, kind: 'order_shipped', period: id, to_email: before.email,
        status: sent.ok ? 'sent' : 'failed', provider_id: sent.ok ? sent.id : null, error: sent.ok ? null : String(sent.error || '').slice(0, 300),
      }).then(() => null, () => null);
    }
  }
  revalidatePath('/admin', 'layout');
  go(shipped ? '/admin/orders?show=shipped' : '/admin/orders', 'ok', shipped ? (mailed ? 'shipped_mailed' : 'shipped') : 'unshipped');
}
