// Alert sent when Google announces a new review for a linked, Pro location.
import { sendEmail } from './send';
import { brandEmail, textBlock, reviewBlock, buttonBlock } from './layout';
import { siteUrl } from '../env';
import { isValidEmail } from '../validation';

const stars = (rating) => (rating ? `${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}` : 'No rating');

export function buildReviewAlert({ businessId, businessName, reviews }) {
  const list = reviews.slice(0, 5);
  const one = reviews.length === 1;
  const subject = one
    ? `New Google review for ${businessName}${list[0].rating ? `: ${list[0].rating} ${list[0].rating === 1 ? 'star' : 'stars'}` : ''}`
    : `${reviews.length} new Google reviews for ${businessName}`;
  const cards = list.map((r) => {
    const text = String(r.comment || '').trim();
    return {
      rating: r.rating,
      name: r.reviewer_name || 'Google user',
      text: text ? (text.length > 400 ? `${text.slice(0, 400)}…` : text) : '(rating only, no text)',
      quiet: !text,
    };
  });
  const more = reviews.length > list.length ? `…and ${reviews.length - list.length} more.` : '';
  const closing = 'You can read it, prepare a reply and publish it from your dashboard. Nothing is ever published without your approval.';
  const button = { href: `${siteUrl()}/dashboard/reviews?location=${businessId}&filter=unreplied`, text: 'Open reviews' };
  const paragraphs = [...cards.map((c) => `${stars(c.rating)}  ${c.name}\n${c.text}`), ...(more ? [more] : []), closing];
  return {
    subject,
    ...brandEmail({
      eyebrow: 'Google reviews',
      heading: one ? `New Google review for ${businessName}` : `${reviews.length} new Google reviews for ${businessName}`,
      paragraphs,
      blocks: [...cards.map(reviewBlock), more ? textBlock(more) : '', '<div style="height:8px;line-height:8px;font-size:0">&nbsp;</div>', buttonBlock(button), textBlock(closing)],
      button,
      footer: 'You receive this email because new-review alerts are on. Turn them off in your ReviewLah account.',
    }),
  };
}

/** Sends one alert for the new reviews of one location, then marks them as alerted. */
export async function sendReviewAlert(admin, { companyId, to, businessId, businessName, reviews }) {
  if (!reviews.length || !isValidEmail(to)) return { ok: false, skipped: true };
  const message = buildReviewAlert({ businessId, businessName, reviews });
  const sent = await sendEmail({ to, ...message, idempotencyKey: `review-alert-${reviews[0].id}` });
  if (sent.skipped) return sent;
  await admin.from('email_log').insert({
    company_id: companyId, kind: 'review_alert', period: '', to_email: to,
    status: sent.ok ? 'sent' : 'failed', provider_id: sent.ok ? sent.id : null, error: sent.ok ? null : String(sent.error || '').slice(0, 300),
  });
  if (sent.ok) {
    await admin.from('google_reviews').update({ alerted_at: new Date().toISOString() }).in('id', reviews.map((r) => r.id));
  }
  return sent;
}
