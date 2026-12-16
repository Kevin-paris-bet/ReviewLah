// Every email a customer can receive from ReviewLah, filled with example data, so the admin can
// read them all in a real mailbox ("Send me every customer email" in /admin/system).
import { orderEmails, listingConfirmedEmail, shippedEmail } from '../orders';
import { billingMessage } from './billing';
import { buildReviewAlert } from './reviews';
import { buildFirstWeekEmail } from './first-week';
import { buildMonthlySummary } from './monthly';
import { simpleEmail } from './layout';

const DAY = 86400000;

export function customerEmailCatalog({ siteUrl, legalName = '' }) {
  const order = {
    id: 'example', email: 'customer@example.my', contact_name: 'Aisha Rahman', business_name: 'Kopi Corner Bangsar',
    quantity: 2, plan: 'month', review_link: null, amount_cents: 15800, currency: 'MYR',
  };
  const result = { plate_codes: ['A7X92', 'B2K4M'], existing_customer: false };
  const month = new Date(Date.now() - 20 * DAY);
  const monthKey = `${month.getUTCFullYear()}-${String(month.getUTCMonth() + 1).padStart(2, '0')}-01`;
  const entry = {
    company_id: 'c1', company_name: 'Kopi Corner', email: 'customer@example.my', contact_name: 'Aisha Rahman', month: monthKey,
    businesses: [
      {
        id: 'b1', name: 'Kopi Corner Bangsar', total: 132, prev_total: 110, nfc: 90, qr: 42,
        best_day: { d: monthKey.replace(/-01$/, '-17'), n: 14 }, peak_hour: 13, peak_weekday: 6, all_time_total: 870,
        plates: [{ code: 'A7X92', label: 'Counter', total: 100 }, { code: 'B2K4M', label: 'Tables', total: 32 }],
      },
    ],
  };
  const reviews = { b1: { new_reviews: 9, prev_new_reviews: 6, avg_rating: 4.56, prev_avg_rating: 4.2, low_ratings: 1, unreplied: 2, total_reviews: 140, avg_all: 4.61 } };
  const effects = { b1: { perMonthBefore: 3, ratio: 3, ratingNow: 4.6, ratingChange: 0.2, total: 140, lowUnreplied: 1 } };
  const oneReview = [{ rating: 5, reviewer_name: 'Mei Ling Tan', comment: 'Best kopi in Bangsar, friendly staff and quick service. Will come back!' }];
  const severalReviews = [
    { rating: 2, reviewer_name: 'Farid Hakim', comment: 'Waited 40 minutes for two drinks on Saturday.' },
    { rating: 5, reviewer_name: 'Siti Aminah', comment: 'Lovely place.' },
    { rating: 4, reviewer_name: 'Daniel Wong', comment: '' },
  ];
  const firstWeek = { total: 23, nfc: 17, qr: 6, peakHour: 13, topPlate: { name: 'Counter', scans: 18 }, reviews: { count: 4, rating: 4.75 } };

  const withSubject = (m) => ({ subject: m.subject, html: m.html, text: m.text });
  return [
    ['Order confirmed (Pro, no Google link given)', withSubject(orderEmails(order, result).customer)],
    ['Order confirmed (Basic, Google link given)', withSubject(orderEmails({ ...order, plan: 'basic', quantity: 1, review_link: 'https://g.page/r/kopi/review', amount_cents: 9900 }, { ...result, plate_codes: ['A7X92'] }).customer)],
    ['Google listing found (sent when you confirm the listing)', withSubject(listingConfirmedEmail({ ...order, review_url: 'https://g.page/r/kopi/review' }))],
    ['Plate shipped (Pro, with tracking link)', withSubject(shippedEmail({ ...order, tracking: 'J&T Express · https://www.jtexpress.my/tracking/JT0012345678' }))],
    ['Plate shipped (Basic, no tracking given)', withSubject(shippedEmail({ ...order, plan: 'basic', quantity: 1, tracking: '' }))],
    ['Your first week (7 days after the first scan, Pro)', withSubject(buildFirstWeekEmail({ contactName: 'Aisha Rahman', businessName: 'Kopi Corner Bangsar', facts: firstWeek, siteUrl, legalName }))],
    ['New Google review alert (one review, Pro)', withSubject(buildReviewAlert({ businessId: 'b1', businessName: 'Kopi Corner Bangsar', reviews: oneReview }))],
    ['New Google reviews alert (several reviews, Pro)', withSubject(buildReviewAlert({ businessId: 'b1', businessName: 'Kopi Corner Bangsar', reviews: severalReviews }))],
    ['Monthly summary (Pro, scans only, Google not connected)', withSubject(buildMonthlySummary(entry, { siteUrl, legalName }))],
    ['Monthly summary (Pro, with Google reviews)', withSubject(buildMonthlySummary(entry, { reviews, effects, siteUrl, legalName }))],
    ['Pro switched on (upgrade from the dashboard, monthly)', withSubject(billingMessage('activated', { businessName: 'Kopi Corner Bangsar', interval: 'month', periodEnd: new Date(Date.now() + 30 * DAY).toISOString() }))],
    ['Pro renewal payment failed', withSubject(billingMessage('payment_failed', { businessName: 'Kopi Corner Bangsar', invoiceUrl: 'https://invoice.stripe.com/i/example' }))],
    ['Pro ended', withSubject(billingMessage('ended', { businessName: 'Kopi Corner Bangsar' }))],
  ];
}

/** The first email of the series: the list, and the emails that other services send. */
export function catalogIndexEmail(list) {
  return {
    subject: `[Preview 0/${list.length}] Every email a ReviewLah customer can receive`,
    ...simpleEmail({
      heading: 'Every email a ReviewLah customer can receive',
      paragraphs: [
        `The ${list.length} emails that follow are the ones ReviewLah sends, filled with example data (Kopi Corner Bangsar), in the order a customer meets them:`,
        list.map(([label], i) => `${i + 1}. ${label}`).join('\n'),
        'Also sent to customers, by other services:',
        '• Login email (Supabase): the link and 8-digit code to log in. A real one is sent to you now, with this series. Its text is edited in Supabase > Authentication > Emails.\n• Change of login email (Supabase): a confirmation sent to the old and the new address. Same place in Supabase.\n• Payment receipts (Stripe): sent after each successful payment and refund. Preview and logo in Stripe > Settings > Business > Customer emails.\n• Google: the email asking the owner to approve ReviewLah as a manager of the listing (written by Google, it cannot be changed).',
        'Reply to me with what you want to change, email by email.',
      ],
    }),
  };
}
