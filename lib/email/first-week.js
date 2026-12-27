// "Your first week": sent once per Pro location, 7 days after the first scan of its plate.
// It replaces a thin first monthly summary (see summaries.js): the customer sees what happened in
// the first days with numbers that already mean something.
import { sendEmail } from './send';
import { brandEmail, textBlock, factsBlock, figuresBlock, splitBlock, noteBlock, buttonBlock } from './layout';
import { siteUrl, resendConfig, legalEntity } from '../env';
import { isValidEmail } from '../validation';
import { firstScanAt } from '../review-data';
import { hourLabel, klParts } from '../time';

const KIND = 'first_week';
const DAY = 86400000;

/** Figures of the first 7 days after the first scan. scans: [{ created_at, source, plate_id }]. */
export function firstWeekFacts(scans, plates, reviews = null) {
  const total = scans.length;
  const nfc = scans.filter((s) => s.source === 'nfc').length;
  const qr = scans.filter((s) => s.source === 'qr').length;
  const byHour = new Map();
  for (const s of scans) {
    const h = klParts(new Date(s.created_at)).hour;
    byHour.set(h, (byHour.get(h) || 0) + 1);
  }
  const peak = [...byHour.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] || null;
  const byPlate = new Map();
  for (const s of scans) byPlate.set(s.plate_id, (byPlate.get(s.plate_id) || 0) + 1);
  const top = plates.length > 1 ? [...byPlate.entries()].sort((a, b) => b[1] - a[1])[0] : null;
  const topPlate = top ? plates.find((p) => p.id === top[0]) : null;
  return {
    total, nfc, qr,
    peakHour: peak && total >= 3 ? peak[0] : null,
    topPlate: topPlate ? { name: topPlate.label || `Plate ${topPlate.code}`, scans: top[1] } : null,
    reviews,
  };
}

export function buildFirstWeekEmail({ contactName, businessName, facts, siteUrl: site, legalName = '' }) {
  const hello = contactName ? `Hello ${String(contactName).split(' ')[0]},` : 'Hello,';
  const lines = [];
  lines.push(`In the 7 days since the first scan, your plate was scanned ${facts.total} ${facts.total === 1 ? 'time' : 'times'}${facts.total ? ` (${facts.nfc} NFC tap${facts.nfc === 1 ? '' : 's'}, ${facts.qr} QR scan${facts.qr === 1 ? '' : 's'})` : ''}.`);
  if (facts.reviews && facts.reviews.count !== null) {
    lines.push(facts.reviews.count > 0
      ? `${facts.reviews.count} new Google ${facts.reviews.count === 1 ? 'review' : 'reviews'} arrived in the same week${facts.reviews.rating ? `, average ${facts.reviews.rating.toFixed(1)} stars` : ''}.`
      : 'No new Google review yet this week: it often takes a few days for the first ones to come.');
  }
  if (facts.peakHour !== null) lines.push(`Busiest time so far: around ${hourLabel(facts.peakHour)}.`);
  if (facts.topPlate) lines.push(`Most used plate: ${facts.topPlate.name} (${facts.topPlate.scans} scans).`);
  const tip = facts.total < 5
    ? 'Customers use the plate most when it is right where they pay. A quick “Could you leave us a review? Just tap here” at the counter makes a big difference.'
    : 'Keep the plate clean and visible at your busiest time, and reply to each new review: customers read the replies.';
  lines.push(`Tip: ${tip[0].toLowerCase()}${tip.slice(1)}`);
  const scanNote = 'A scan means someone tapped or scanned your plate. It does not prove that a review was posted. Your monthly summary starts next month.';
  lines.push(scanNote);
  const reviewCount = facts.reviews && facts.reviews.count !== null ? facts.reviews.count : null;
  const figures = [{ value: facts.total, label: `${facts.total === 1 ? 'scan' : 'scans'} in the 7 days since the first scan` }];
  if (reviewCount > 0) figures.push({ value: reviewCount, label: `new Google ${reviewCount === 1 ? 'review' : 'reviews'} in the same week${facts.reviews.rating ? `, average ${facts.reviews.rating.toFixed(1)} stars` : ''}` });
  const details = [
    ...(facts.peakHour !== null ? [['Busiest time so far', `Around ${hourLabel(facts.peakHour)}`]] : []),
    ...(facts.topPlate ? [['Most used plate', `${facts.topPlate.name} (${facts.topPlate.scans} scans)`]] : []),
  ];
  const button = { href: `${site}/dashboard`, text: 'Open my dashboard' };
  return {
    subject: `Your first week with ReviewLah — ${businessName}`,
    ...brandEmail({
      eyebrow: 'ReviewLah Pro',
      heading: `Your first week at ${businessName}`,
      paragraphs: [hello, ...lines],
      preview: lines[0],
      blocks: [
        textBlock(hello),
        figuresBlock(figures),
        splitBlock([
          { value: facts.nfc, label: `${facts.nfc} NFC tap${facts.nfc === 1 ? '' : 's'}` },
          { value: facts.qr, label: `${facts.qr} QR scan${facts.qr === 1 ? '' : 's'}` },
        ]),
        reviewCount === 0 ? textBlock('No new Google review yet this week: it often takes a few days for the first ones to come.') : '',
        details.length ? factsBlock(details) : '',
        noteBlock({ title: 'Tip', text: tip, tone: 'green' }),
        buttonBlock(button),
        textBlock(scanNote),
      ],
      button,
      footer: `You receive this email once, one week after your plate's first scan.${legalName ? ` ${legalName}` : ''}`,
    }),
  };
}

/**
 * Daily: every Pro location whose first scan was 7 to 13 days ago and that has not received the
 * email yet. Returns { checked, sent, failed }.
 */
export async function sendFirstWeekEmails(admin, { now = Date.now(), deadline = Infinity, to = null } = {}) {
  const out = { checked: 0, sent: 0, failed: 0 };
  if (!resendConfig().apiKey) return { ...out, skipped: 'RESEND_API_KEY is not configured' };
  const since = new Date(now - 45 * DAY).toISOString();
  const { data: businesses } = await admin.from('businesses').select('id,name,company_id').gte('created_at', since).limit(300);
  for (const b of businesses || []) {
    if (Date.now() > deadline) break;
    const { data: pro } = await admin.rpc('business_is_pro', { p_business_id: b.id });
    if (pro !== true) continue;
    const { data: plates } = await admin.from('plates').select('id,code,label').eq('business_id', b.id);
    const first = await firstScanAt(admin, (plates || []).map((p) => p.id));
    if (!first) continue;
    const age = now - Date.parse(first);
    if (age < 7 * DAY || age >= 14 * DAY) continue;
    out.checked += 1;
    const { data: done } = await admin.from('email_log').select('id').eq('kind', KIND).eq('period', b.id).eq('status', 'sent').limit(1);
    if (done?.length) continue;
    const { data: company } = await admin.from('companies').select('owner_email,contact_name,email_monthly_summary').eq('id', b.company_id).maybeSingle();
    if (!company?.email_monthly_summary || !isValidEmail(to || company.owner_email)) continue;
    const end = new Date(Date.parse(first) + 7 * DAY).toISOString();
    const { data: scans } = await admin.from('scans').select('created_at,source,plate_id').in('plate_id', (plates || []).map((p) => p.id)).gte('created_at', first).lt('created_at', end).limit(5000);
    let reviews = null;
    const { data: link } = await admin.from('google_locations').select('business_id').eq('business_id', b.id).maybeSingle();
    if (link) {
      const { data: rows } = await admin.from('google_reviews').select('rating').eq('business_id', b.id).gte('create_time', first).lt('create_time', end);
      const count = (rows || []).length;
      reviews = { count, rating: count ? rows.reduce((s, r) => s + Number(r.rating || 0), 0) / count : null };
    }
    const message = buildFirstWeekEmail({
      contactName: company.contact_name, businessName: b.name, facts: firstWeekFacts(scans || [], plates || [], reviews), siteUrl: siteUrl(), legalName: legalEntity().name,
    });
    const recipient = to || company.owner_email;
    const sent = await sendEmail({ to: recipient, ...message, idempotencyKey: `${KIND}-${b.id}` });
    await admin.from('email_log').insert({
      company_id: b.company_id, kind: KIND, period: b.id, to_email: recipient,
      status: sent.ok ? 'sent' : 'failed', provider_id: sent.ok ? sent.id : null, error: sent.ok ? null : String(sent.error || 'not sent').slice(0, 300),
    });
    if (sent.ok) out.sent += 1;
    else out.failed += 1;
  }
  return out;
}
