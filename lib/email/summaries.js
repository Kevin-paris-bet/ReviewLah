// Sends the monthly summary to every customer with at least one Pro location.
// Safe to run several times for the same month: a customer who already received it is skipped
// (email_log), and Resend ignores a duplicate of the same message for 24 hours.
import { buildMonthlySummary } from './monthly';
import { sendEmail } from './send';
import { resendConfig, siteUrl, legalEntity, gbpEnabled } from '../env';
import { isValidEmail } from '../validation';
import { loadReviewData, firstScanAt } from '../review-data';
import { plateEffect } from '../insights';

// Before / since the plate comparison and the Google rating, for the connected locations of one customer.
// Best effort: a location whose figures cannot be loaded simply gets the comparison with last month.
async function effectsFor(admin, entry, reviews) {
  const out = {};
  for (const b of entry.businesses || []) {
    if (!reviews[b.id]) continue;
    try {
      const data = await loadReviewData(admin, b.id);
      if (!data.linked) continue;
      const effect = plateEffect({ reviews: data.reviews, firstTapAt: data.firstTapAt, complete: data.complete, googleRating: data.location?.average_rating, googleTotal: data.location?.total_review_count });
      out[b.id] = { ...effect, lowUnreplied: data.unreplied.filter((r) => Number(r.rating) <= 3).length };
    } catch (error) {
      console.error('[monthly] plate effect', b.id, error?.message);
    }
  }
  return out;
}

const KIND = 'monthly_summary';
const DAY = 86400000;

/**
 * A customer whose first plate scan came less than 14 days before the end of the month gets no
 * summary for that month (a few days of figures look thin): the "first week" email covers it, and
 * the monthly summary starts the month after.
 */
export async function tooEarlyForSummary(admin, entry, month) {
  const ids = (entry.businesses || []).map((b) => b.id);
  if (!ids.length) return true;
  const { data: plates } = await admin.from('plates').select('id').in('business_id', ids);
  const first = await firstScanAt(admin, (plates || []).map((p) => p.id));
  if (!first) return true;
  const [y, m] = String(month).slice(0, 7).split('-').map(Number);
  const monthEnd = Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1) - 8 * 3600 * 1000; // midnight in Kuala Lumpur
  return monthEnd - Date.parse(first) < 14 * DAY;
}

/**
 * admin: service-role client. month: 'YYYY-MM-01' (Malaysia calendar month).
 * companyId: only this customer. force: send again even if already sent (admin test).
 * to: send to this address instead of the customer's (admin test). deadline: stop before this time (ms).
 */
export async function sendMonthlySummaries(admin, { month, companyId = null, force = false, to = null, deadline = Infinity } = {}) {
  const period = String(month).slice(0, 7);
  const result = { period, candidates: 0, sent: 0, already_sent: 0, too_early: 0, failed: 0, remaining: 0 };
  if (!resendConfig().apiKey) return { ...result, skipped: 'RESEND_API_KEY is not configured' };

  const { data, error } = await admin.rpc('monthly_summary_data', { p_month: month });
  if (error) return { ...result, error: error.message };
  let entries = Array.isArray(data) ? data : [];
  if (companyId) entries = entries.filter((e) => e.company_id === companyId);
  result.candidates = entries.length;
  if (!entries.length) return result;

  let reviews = {};
  if (gbpEnabled()) {
    const r = await admin.rpc('monthly_review_data', { p_month: month });
    if (!r.error && r.data && typeof r.data === 'object') reviews = r.data;
  }

  let done = new Set();
  if (!force) {
    const { data: log } = await admin.from('email_log').select('company_id').eq('kind', KIND).eq('period', period).eq('status', 'sent');
    done = new Set((log || []).map((row) => row.company_id));
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (done.has(entry.company_id)) {
      result.already_sent += 1;
      continue;
    }
    if (Date.now() > deadline) {
      result.remaining = entries.length - i;
      break;
    }
    if (!force && await tooEarlyForSummary(admin, entry, month).catch(() => false)) {
      result.too_early += 1;
      continue;
    }
    const recipient = to || entry.email;
    if (!isValidEmail(recipient)) {
      result.failed += 1;
      continue;
    }
    const effects = Object.keys(reviews).length ? await effectsFor(admin, entry, reviews) : {};
    const message = buildMonthlySummary(entry, { reviews, effects, siteUrl: siteUrl(), legalName: legalEntity().name });
    const sent = await sendEmail({
      to: recipient,
      subject: message.subject,
      html: message.html,
      text: message.text,
      idempotencyKey: force ? undefined : `${KIND}-${entry.company_id}-${period}`,
    });
    await admin.from('email_log').insert({
      company_id: entry.company_id,
      kind: force ? `${KIND}_test` : KIND,
      period: force ? '' : period,
      to_email: recipient,
      status: sent.ok ? 'sent' : 'failed',
      provider_id: sent.ok ? sent.id : null,
      error: sent.ok ? null : String(sent.error || 'not sent').slice(0, 300),
    });
    if (sent.ok) result.sent += 1;
    else result.failed += 1;
  }
  return result;
}
