// Monthly summary email (Pro): scans and trends for each Pro location of one customer, plus Google
// review trends when Google is connected. Pure functions: the figures come from the SQL functions
// monthly_summary_data() and monthly_review_data(), already bucketed in Malaysia time.
import { trend, share } from '../stats.js';
import { formatMonth, formatDay, hourLabel, weekdayName } from '../time.js';

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (value) => (Number(value) || 0).toLocaleString('en-MY');

function trendText(current, previous, previousLabel) {
  const t = trend(current, previous);
  if (t.direction === 'new') return `No scans in ${previousLabel} to compare with`;
  if (t.direction === 'flat') return `Same as ${previousLabel}`;
  return `${t.text} vs ${previousLabel} (${n(previous)})`;
}

/** Plain facts about one location's month, shared by the HTML and the text versions. */
export function locationFacts(b, previousLabel) {
  const total = Number(b.total) || 0;
  const facts = [];
  if (total > 0) {
    facts.push(['NFC taps', `${n(b.nfc)} (${share(b.nfc, total)}%)`]);
    facts.push(['QR scans', `${n(b.qr)} (${share(b.qr, total)}%)`]);
    if (b.best_day) facts.push(['Best day', `${formatDay(b.best_day.d, { weekday: true })} (${n(b.best_day.n)} scans)`]);
    if (b.peak_weekday) facts.push(['Busiest day of the week', weekdayName(b.peak_weekday)]);
    if (b.peak_hour !== null && b.peak_hour !== undefined) facts.push(['Busiest hour', `${hourLabel(b.peak_hour)}–${hourLabel(b.peak_hour + 1)}`]);
  }
  facts.push(['All-time scans', n(b.all_time_total)]);
  return { total, trend: trendText(total, b.prev_total, previousLabel), facts };
}

/** Google review figures of one location for the month, or null when Google is not connected. */
export function reviewFacts(r, previousLabel) {
  if (!r) return null;
  const facts = [];
  const count = Number(r.new_reviews) || 0;
  facts.push(['New reviews', `${n(count)} (${previousLabel}: ${n(r.prev_new_reviews)})`]);
  if (count > 0 && r.avg_rating !== null && r.avg_rating !== undefined) {
    const prev = r.prev_avg_rating !== null && r.prev_avg_rating !== undefined ? `, ${previousLabel}: ${Number(r.prev_avg_rating).toFixed(1)}` : '';
    facts.push(['Average rating of new reviews', `${Number(r.avg_rating).toFixed(1)} / 5${prev}`]);
  }
  if (Number(r.low_ratings) > 0) facts.push(['Reviews with 1 or 2 stars', n(r.low_ratings)]);
  if (Number(r.unreplied) > 0) facts.push(['Reviews waiting for a reply', n(r.unreplied)]);
  if (Number(r.total_reviews) > 0 && r.avg_all !== null && r.avg_all !== undefined) {
    facts.push(['All imported reviews', `${n(r.total_reviews)}, average ${Number(r.avg_all).toFixed(1)} / 5`]);
  }
  return { count, facts };
}

/** "That is 2.8 times your monthly average before the plate (3.3)." or a comparison with last month. */
export function reviewComparison(review, effect, previousLabel) {
  if (effect && effect.ratio !== null && effect.ratio !== undefined && effect.ratio >= 1.1 && effect.perMonthBefore) {
    return `That is ${effect.ratio} times your monthly average before the plate (${effect.perMonthBefore}).`;
  }
  return `${previousLabel}: ${n(review?.prev_new_reviews)}.`;
}

/** One-line tip drawn from the month's busiest time, or null. */
export function monthTip(b) {
  if (!(Number(b.total) > 0) || !b.peak_weekday || b.peak_hour === null || b.peak_hour === undefined) return null;
  return `${weekdayName(b.peak_weekday)} around ${hourLabel(b.peak_hour)} is your busiest time. Keep the plate clear and easy to reach then.`;
}

/**
 * entry: one element of monthly_summary_data(); reviews: { [business_id]: figures } or undefined;
 * effects: { [business_id]: { perMonthBefore, ratio, ratingNow, ratingChange, total, lowUnreplied } } (optional).
 * Returns { subject, html, text }.
 */
export function buildMonthlySummary(entry, { reviews = {}, effects = {}, siteUrl, legalName = '' } = {}) {
  const monthLong = formatMonth(entry.month, { long: true });
  const monthName = monthLong.split(' ')[0];
  const previous = new Date(`${String(entry.month).slice(0, 10)}T00:00:00Z`);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  const previousLabel = formatMonth(previous.toISOString().slice(0, 10), { long: true }).split(' ')[0];
  const businesses = entry.businesses || [];
  const grandTotal = businesses.reduce((sum, b) => sum + (Number(b.total) || 0), 0);
  const grandPrev = businesses.reduce((sum, b) => sum + (Number(b.prev_total) || 0), 0);
  const overall = trend(grandTotal, grandPrev);
  const change = overall.direction === 'up' || overall.direction === 'down' ? ` (${overall.text})` : '';
  const newReviews = businesses.reduce((sum, b) => sum + (reviews[b.id] ? Number(reviews[b.id].new_reviews) || 0 : 0), 0);
  const subject = newReviews > 0
    ? `${monthName}: ${n(newReviews)} new Google ${newReviews === 1 ? 'review' : 'reviews'} for ${entry.company_name}`
    : `${monthLong}: ${n(grandTotal)} plate ${grandTotal === 1 ? 'scan' : 'scans'}${change} — ${entry.company_name}`;
  const hello = entry.contact_name ? `Hello ${String(entry.contact_name).split(' ')[0]},` : 'Hello,';
  const intro = `Here is how your ReviewLah ${businesses.length > 1 || businesses.some((b) => (b.plates || []).length > 1) ? 'plates were' : 'plate was'} used in ${monthLong}.`;
  const scanNote = 'A scan means someone tapped or scanned your plate and your Google review page opened. It does not prove that a review was posted.';
  const dashboard = `${siteUrl}/dashboard/analytics`;
  const reviewsLink = `${siteUrl}/dashboard/reviews`;
  const settings = `${siteUrl}/dashboard/account`;

  const blocks = businesses.map((b) => {
    const facts = locationFacts(b, previousLabel);
    const review = reviewFacts(reviews[b.id], previousLabel);
    const plates = (b.plates || []).length > 1 ? b.plates : [];
    return { b, facts, review, r: reviews[b.id] || null, effect: effects[b.id] || null, plates, tip: monthTip(b) };
  });

  // Text version
  const lines = [hello, '', intro, ''];
  for (const { b, facts, review, r, effect, plates, tip } of blocks) {
    lines.push(`${b.name}`);
    if (review) {
      lines.push(`${n(review.count)} new Google ${review.count === 1 ? 'review' : 'reviews'} in ${monthName}. ${reviewComparison(r, effect, previousLabel)}`);
      if (effect && effect.ratingNow) lines.push(`Google rating: ${Number(effect.ratingNow).toFixed(1)} / 5${effect.total ? `, ${n(effect.total)} reviews` : ''}`);
      if (Number(r.unreplied) > 0) lines.push(`${n(r.unreplied)} ${Number(r.unreplied) === 1 ? 'review is' : 'reviews are'} waiting for your reply: ${reviewsLink}`);
    }
    lines.push(`Plate scans: ${n(facts.total)} — ${facts.trend}`);
    for (const [label, value] of facts.facts) lines.push(`  ${label}: ${value}`);
    for (const p of plates) lines.push(`  ${p.label ? `${p.label} (${p.code})` : `Plate ${p.code}`}: ${n(p.total)} scans`);
    if (review) {
      lines.push('  Google reviews (from your connected Google Business Profile)');
      for (const [label, value] of review.facts) lines.push(`    ${label}: ${value}`);
    }
    if (tip) lines.push(`Tip of the month: ${tip}`);
    lines.push('');
  }
  lines.push(scanNote, '', `Full analytics: ${dashboard}`, '', `You receive this email because the monthly summary is on for ${entry.company_name}. Turn it off in your account: ${settings}`);
  if (legalName) lines.push(legalName);

  // HTML version (tables and inline styles: the only layout every mail app respects)
  const row = (label, value, last = false) => `<tr><td style="padding:8px 0;color:#536780;font-size:14px;${last ? '' : 'border-bottom:1px solid #edf1f7;'}">${esc(label)}</td><td style="padding:8px 0 8px 12px;text-align:right;font-size:14px;color:#0b2143;font-weight:700;${last ? '' : 'border-bottom:1px solid #edf1f7;'}">${esc(value)}</td></tr>`;
  const htmlBlocks = blocks.map(({ b, facts, review, r, effect, plates, tip }) => {
    const plateRows = [['Plate scans', `${n(facts.total)} · ${facts.trend}`], ...facts.facts, ...plates.map((p) => [p.label ? `${p.label} (${p.code})` : `Plate ${p.code}`, `${n(p.total)} scans`])];
    const rating = effect && effect.ratingNow ? Number(effect.ratingNow) : (r && r.avg_all !== null && r.avg_all !== undefined && Number(r.total_reviews) > 0 ? Number(r.avg_all) : null);
    const ratingTotal = effect && effect.total ? effect.total : (r ? r.total_reviews : 0);
    const ratingChange = effect && effect.ratingChange ? effect.ratingChange : null;
    const unreplied = r ? Number(r.unreplied) || 0 : 0;
    const low = effect && effect.lowUnreplied ? effect.lowUnreplied : 0;
    return `
    <tr><td style="padding:22px 24px 4px">
      <div style="font-size:13px;font-weight:700;letter-spacing:.04em;color:#536780;text-transform:uppercase">${esc(b.name)}</div>
      ${review ? `
      <div style="font-size:26px;line-height:1.2;font-weight:800;color:#0b2143;margin:6px 0 0">${n(review.count)} new Google ${review.count === 1 ? 'review' : 'reviews'} in ${esc(monthName)}</div>
      <div style="font-size:15px;line-height:1.5;color:#536780;margin-top:6px">${esc(reviewComparison(r, effect, previousLabel))}</div>
      ${rating !== null ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;background:#edf4ff;border-radius:12px"><tr>
        <td style="padding:12px 14px;width:1%;white-space:nowrap;font-size:30px;font-weight:800;color:#0b2143">${rating.toFixed(1)} <span style="color:#e8a300;font-size:20px">&#9733;</span></td>
        <td style="padding:12px 14px 12px 4px;font-size:13px;line-height:1.5;color:#536780">Google rating${ratingTotal ? `, ${n(ratingTotal)} reviews` : ''}${ratingChange ? `<br><strong style="color:${ratingChange > 0 ? '#14733b' : '#8f2020'}">${ratingChange > 0 ? '+' : '−'}${Math.abs(ratingChange).toFixed(1)} since your plate</strong>` : ''}</td>
      </tr></table>` : ''}
      ${unreplied > 0 ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:12px;background:#fff7f7;border:1px solid #f3c7c7;border-radius:12px"><tr><td style="padding:14px">
        <div style="font-size:15px;line-height:1.5;color:#0b2143"><strong>${n(unreplied)} ${unreplied === 1 ? 'review is' : 'reviews are'} waiting for your reply</strong>${low > 0 ? `, ${low === 1 ? 'one' : n(low)} with 3 stars or less` : ''}. A reply takes about a minute with an AI draft.</div>
        <a href="${esc(reviewsLink)}" style="display:inline-block;margin-top:10px;background:#1555ef;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;border-radius:9px;padding:9px 16px">Reply now</a>
      </td></tr></table>` : ''}
      <div style="font-size:12px;color:#536780;margin-top:8px">Google reviews come from your connected Google Business Profile. Counted separately from scans.</div>
      <div style="margin-top:18px;font-size:12px;font-weight:700;letter-spacing:.06em;color:#536780">YOUR PLATES IN ${esc(monthName.toUpperCase())}</div>` : `
      <div style="font-size:40px;line-height:1.1;font-weight:800;color:#1555ef;margin:6px 0 2px">${n(facts.total)}</div>
      <div style="font-size:14px;color:#536780">scans in ${esc(monthLong)} · ${esc(facts.trend)}</div>`}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:6px">
        ${(review ? plateRows : plateRows.slice(1)).map(([label, value], i, all) => row(label, value, i === all.length - 1)).join('')}
      </table>
      ${review && review.facts.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px">
        <tr><td colspan="2" style="font-size:12px;font-weight:700;letter-spacing:.06em;color:#536780;padding-bottom:2px">GOOGLE REVIEWS IN ${esc(monthName.toUpperCase())}</td></tr>
        ${review.facts.map(([label, value], i, all) => row(label, value, i === all.length - 1)).join('')}
      </table>` : ''}
      ${tip ? `<div style="margin-top:14px;background:#f5f8fd;border-radius:12px;padding:12px 14px;font-size:14px;line-height:1.5;color:#0b2143"><strong>Tip of the month:</strong> ${esc(tip)}</div>` : ''}
    </td></tr>`;
  }).join('');

  const preview = newReviews > 0 ? `${n(newReviews)} new Google ${newReviews === 1 ? 'review' : 'reviews'} and ${n(grandTotal)} plate scans in ${monthLong}.` : `${n(grandTotal)} scans in ${monthLong}${change}.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;background:#f5f8fd;font-family:Arial,Helvetica,sans-serif;color:#0b2143">
<div style="display:none;max-height:0;overflow:hidden">${esc(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f8fd"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dce6f3;border-radius:16px">
    <tr><td style="padding:22px 24px 0">
      <div style="font-size:20px;font-weight:800;color:#0b2143">ReviewLah<span style="background:#1555ef;color:#fff;border-radius:4px;padding:0 3px;margin-left:2px">.my</span></div>
      <p style="font-size:15px;line-height:1.6;margin:16px 0 0">${esc(hello)}</p>
      <p style="font-size:15px;line-height:1.6;margin:6px 0 0">${esc(intro)}</p>
    </td></tr>
    ${htmlBlocks}
    <tr><td style="padding:18px 24px 6px">
      <a href="${esc(dashboard)}" style="display:inline-block;border:1.5px solid #0b2143;color:#0b2143;text-decoration:none;font-weight:700;font-size:15px;border-radius:9px;padding:11px 20px">Open your dashboard</a>
    </td></tr>
    <tr><td style="padding:12px 24px 22px">
      <p style="font-size:12px;line-height:1.6;color:#536780;margin:0 0 8px">${esc(scanNote)}</p>
      <p style="font-size:12px;line-height:1.6;color:#536780;margin:0">You receive this email because the monthly summary is on for ${esc(entry.company_name)}. <a href="${esc(settings)}" style="color:#536780">Turn it off in your account</a>.${legalName ? ` ${esc(legalName)}.` : ''}</p>
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;

  return { subject, html, text: lines.join('\n') };
}
