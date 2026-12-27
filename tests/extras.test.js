import { describe, it, expect, afterEach } from 'vitest';
import { waNumber, waLink, orderWhatsApp } from '../lib/whatsapp.js';
import { firstWeekFacts, buildFirstWeekEmail } from '../lib/email/first-week.js';
import { tooEarlyForSummary } from '../lib/email/summaries.js';
import { sendTelegram, recentTelegramChats, notifyAdmin } from '../lib/telegram.js';

describe('WhatsApp links', () => {
  it('normalises Malaysian numbers', () => {
    expect(waNumber('012-345 6789')).toBe('60123456789');
    expect(waNumber('+60 17-816 0732')).toBe('60178160732');
    expect(waNumber('0060178160732')).toBe('60178160732');
    expect(waNumber('123')).toBeNull();
    expect(waLink('', 'hi')).toBeNull();
    expect(waLink('0123456789', 'Hi there')).toBe('https://wa.me/60123456789?text=Hi%20there');
  });
  it('writes a message that fits the order', () => {
    const o = { contact_name: 'Nurul Aziz', business_name: 'Roti Corner', quantity: 2 };
    expect(orderWhatsApp({ ...o, status: 'pending' })).toMatch(/^Hi Nurul, .*payment was not completed/);
    expect(orderWhatsApp({ ...o, status: 'paid' }, { listingToConfirm: true })).toMatch(/link of your Google listing/);
    expect(orderWhatsApp({ ...o, status: 'shipped', tracking: 'JT123' })).toMatch(/tracking: JT123/);
  });
});

describe('first week email', () => {
  it('sums the first 7 days', () => {
    const plates = [{ id: 'a', code: 'AAAAA', label: 'Counter' }, { id: 'b', code: 'BBBBB', label: null }];
    const scans = [
      { created_at: '2026-12-01T04:10:00Z', source: 'nfc', plate_id: 'a' },
      { created_at: '2026-12-01T04:40:00Z', source: 'nfc', plate_id: 'a' },
      { created_at: '2026-12-02T04:20:00Z', source: 'qr', plate_id: 'b' },
    ];
    const facts = firstWeekFacts(scans, plates, { count: 2, rating: 4.5 });
    expect(facts).toMatchObject({ total: 3, nfc: 2, qr: 1, peakHour: 12, topPlate: { name: 'Counter', scans: 2 } });
    const mail = buildFirstWeekEmail({ contactName: 'Nurul Aziz', businessName: 'Roti Corner', facts, siteUrl: 'https://x.my' });
    expect(mail.subject).toBe('Your first week with ReviewLah — Roti Corner');
    expect(mail.text).toContain('scanned 3 times (2 NFC taps, 1 QR scan)');
    expect(mail.text).toContain('2 new Google reviews arrived in the same week, average 4.5 stars');
    expect(mail.text).toContain('Busiest time so far: around 12 pm');
    expect(mail.text).toContain('Most used plate: Counter (2 scans)');
  });
});

describe('first monthly summary', () => {
  const fake = (first) => ({
    from: () => {
      const q = { select: () => q, in: () => q, gte: () => q, order: () => q,
        limit: () => Promise.resolve({ data: first ? [{ created_at: first }] : [] }),
        then: (r) => Promise.resolve({ data: [{ id: 'p1' }] }).then(r) };
      return q;
    },
  });
  const entry = { businesses: [{ id: 'b1' }] };
  it('waits when the first scan came less than 14 days before the month ends', async () => {
    expect(await tooEarlyForSummary(fake('2026-11-25T02:00:00Z'), entry, '2026-11-01')).toBe(true);
    expect(await tooEarlyForSummary(fake('2026-11-10T02:00:00Z'), entry, '2026-11-01')).toBe(false);
    expect(await tooEarlyForSummary(fake(null), entry, '2026-11-01')).toBe(true);
  });
});

describe('Telegram alerts', () => {
  const saved = process.env.TELEGRAM_BOT_TOKEN;
  afterEach(() => { process.env.TELEGRAM_BOT_TOKEN = saved || ''; });
  it('does nothing without a bot token', async () => {
    process.env.TELEGRAM_BOT_TOKEN = '';
    expect(await notifyAdmin('x', { admin: null })).toMatchObject({ skipped: true });
  });
  it('sends a message and lists private chats', async () => {
    process.env.TELEGRAM_BOT_TOKEN = 'T';
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith('/getUpdates')) {
        return { json: async () => ({ ok: true, result: [
          { message: { chat: { id: 42, type: 'private', first_name: 'Kevin', username: 'kev' } } },
          { message: { chat: { id: -5, type: 'group', title: 'x' } } },
        ] }) };
      }
      return { json: async () => ({ ok: true, result: {} }) };
    };
    expect(await sendTelegram(42, 'hello', { fetchImpl })).toMatchObject({ ok: true });
    expect(calls[0].url).toBe('https://api.telegram.org/botT/sendMessage');
    expect(calls[0].body).toMatchObject({ chat_id: 42, text: 'hello' });
    expect(await recentTelegramChats({ fetchImpl })).toEqual({ ok: true, chats: [{ id: 42, name: 'Kevin (@kev)' }] });
  });
});

import { customerEmailCatalog, catalogIndexEmail } from '../lib/email/catalog.js';
import { buildReviewAlert } from '../lib/email/reviews.js';
describe('customer email catalog', () => {
  it('renders every customer email with a subject, html and text', () => {
    const list = customerEmailCatalog({ siteUrl: 'https://www.reviewlah.my', legalName: 'X LLC' });
    expect(list.length).toBe(13);
    for (const [label, m] of list) {
      expect(label).toBeTruthy();
      expect(m.subject.length).toBeGreaterThan(5);
      expect(m.html).toContain('<html');
      expect(m.text.length).toBeGreaterThan(40);
      expect(m.text).not.toContain('undefined');
      expect(m.html).not.toContain('NaN');
    }
    expect(catalogIndexEmail(list).text).toContain('13. Pro ended');
  });

  it('shows the same key facts in the designed version and escapes customer text', () => {
    const list = customerEmailCatalog({ siteUrl: 'https://www.reviewlah.my' });
    const html = (i) => list[i - 1][1].html;
    expect(html(1)).toContain('Pro × 2, RM78 / month (RM39 per plate)');
    expect(html(1)).toContain('at the latest 14 days after your order');
    expect(html(1)).toContain('/assets/email-plate.jpg');
    expect(html(4)).toContain('JT0012345678');
    expect(html(8)).toContain('Waited 40 minutes');
    expect(html(12)).toContain('https://invoice.stripe.com/i/example');
    const bad = buildReviewAlert({ businessId: 'b', businessName: 'A <b>&', reviews: [{ rating: null, reviewer_name: '<img src=x>', comment: '<script>1</script>' }] }).html;
    expect(bad).not.toMatch(/<script>|<img src=x>|A <b>/);
    expect(bad).toContain('No rating');
  });
});
