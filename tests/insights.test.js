import { describe, it, expect } from 'vitest';
import { plateEffect, monthlyReviews, reviewWindow, replyStats, quietPlates, weeklyTapsAndReviews, suggestions, guessLanguage } from '../lib/insights.js';
import { parseThemes, buildThemesRequest } from '../lib/ai/themes.js';
import { buildMonthlySummary, reviewComparison, monthTip } from '../lib/email/monthly.js';
import { OFFERED_LANGUAGES, DRAFT_LANGUAGES } from '../lib/ai/drafts.js';

const DAY = 86400000;
const NOW = Date.parse('2026-12-09T08:00:00Z');
const at = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();

describe('plate effect (Google reviews before and since the first scan)', () => {
  // First tap 90 days ago; 6 months before it: 18 reviews (3 a month); since: 27 reviews.
  const before = Array.from({ length: 18 }, (_, i) => ({ rating: 4, create_time: at(95 + i * 9) }));
  const since = Array.from({ length: 27 }, (_, i) => ({ rating: 5, create_time: at(1 + i * 3) }));
  const reviews = [...before, ...since];

  it('compares reviews per month and says by how much', () => {
    const e = plateEffect({ reviews, firstTapAt: at(90), now: NOW, googleRating: 4.3, googleTotal: 214 });
    expect(e.state).toBe('ready');
    expect(e.perMonthBefore).toBe(3);
    expect(e.perMonthSince).toBe(9.1);
    expect(e.ratio).toBe(3);
    expect(e.ratingBefore).toBe(4);
    expect(e.ratingNow).toBe(4.3);
    expect(e.ratingChange).toBe(0.3);
    expect(e.total).toBe(214);
  });

  it('waits for 30 days before giving a monthly figure', () => {
    const e = plateEffect({ reviews, firstTapAt: at(10), now: NOW });
    expect(e.state).toBe('early');
    expect(e.perMonthSince).toBeNull();
    expect(e.sinceCount).toBe(4);
  });

  it('has nothing to compare when there was no scan yet or no history before', () => {
    expect(plateEffect({ reviews, firstTapAt: null, now: NOW }).state).toBe('no_tap');
    const e = plateEffect({ reviews: since, firstTapAt: at(90), now: NOW });
    expect(e.perMonthBefore).toBe(0);
    expect(e.ratio).toBeNull();
    expect(e.ratingBefore).toBeNull();
  });

  it('only compares with the months it has when the import was capped', () => {
    const recent = Array.from({ length: 60 }, (_, i) => ({ rating: 4, create_time: at(91 + i) }));
    const e = plateEffect({ reviews: recent, firstTapAt: at(90), now: NOW, complete: false });
    expect(e.beforeMonths).toBe(2);
    expect(e.perMonthBefore).toBe(30.4);
    // Less than a month of history before the plate: no monthly figure rather than a wrong one.
    expect(plateEffect({ reviews: recent.slice(0, 20), firstTapAt: at(90), now: NOW, complete: false }).perMonthBefore).toBeNull();
  });
});

describe('other review figures', () => {
  const reviews = [
    { rating: 2, create_time: at(2), replied: false },
    { rating: 5, create_time: at(5), replied: true },
    { rating: 4, create_time: at(40), replied: true },
    { rating: 3, create_time: at(45), reply_comment: 'Thanks' },
  ];
  it('counts the last 30 days against the 30 before', () => {
    expect(reviewWindow(reviews, { now: NOW })).toEqual({ count: 2, previous: 2, average: 3.5 });
  });
  it('computes the reply rate', () => {
    expect(replyStats(reviews)).toEqual({ total: 4, replied: 3, unreplied: 1, rate: 75 });
  });
  it('builds six months, the current one flagged, blue from the plate month', () => {
    const months = monthlyReviews(reviews, { now: NOW, firstTapAt: '2026-10-12T02:00:00Z' });
    expect(months.map((m) => m.key)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(months.at(-1).current).toBe(true);
    expect(months.find((m) => m.plateStart).key).toBe('2026-10');
    expect(months.filter((m) => m.withPlate).length).toBe(3);
    expect(months.at(-1).value).toBe(2);
  });
});

describe('quiet plates', () => {
  it('flags active plates with no scan for 7 days, not new or paused ones', () => {
    const plates = [
      { id: 'a', active: true, created_at: at(60), last_scan_at: at(1) },
      { id: 'b', active: true, created_at: at(60), last_scan_at: at(9) },
      { id: 'c', active: true, created_at: at(3), last_scan_at: null },
      { id: 'd', active: false, created_at: at(60), last_scan_at: at(30) },
      { id: 'e', active: true, created_at: at(20), last_scan_at: null },
    ];
    expect(quietPlates(plates, { now: NOW }).map((p) => p.id)).toEqual(['b', 'e']);
  });
});

describe('weekly scans and reviews', () => {
  it('cuts the last 84 days into 12 weeks ending today and counts reviews on the same days', () => {
    const daily = Array.from({ length: 90 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 8, 11) + i * DAY).toISOString().slice(0, 10);
      return { d, total: 2 };
    });
    const weeks = weeklyTapsAndReviews(daily, [{ create_time: '2026-12-08T04:00:00Z' }, { create_time: '2026-09-01T04:00:00Z' }], { today: '2026-12-09' });
    expect(weeks).toHaveLength(12);
    expect(weeks.at(-1).end).toBe('2026-12-09');
    expect(weeks.every((w) => w.taps === 14 && !w.partial)).toBe(true);
    expect(weeks.at(-1).reviews).toBe(1);
    expect(weeks.reduce((s, w) => s + w.reviews, 0)).toBe(1);
  });
});

describe('suggestions', () => {
  const stats = {
    total: 520, nfc: 330, qr: 175,
    weekdays: [42, 71, 59, 51, 68, 123, 106],
    hours: Array.from({ length: 24 }, (_, h) => (h === 12 ? 60 : h === 19 ? 57 : 5)),
    plates: [{ id: 1, label: 'Counter', total: 299, prev: 293 }, { id: 2, label: 'Table 4', total: 140, prev: 128 }, { id: 3, label: 'Terrace', total: 81, prev: 82 }],
  };
  it('gives the busiest time, a plate tip and the replies waiting', () => {
    const tips = suggestions({ stats, unreplied: 4, lowUnreplied: 1 });
    expect(tips.map((t) => t.key)).toEqual(['peak', 'plate', 'reply']);
    expect(tips[0].text).toContain('Saturday is your busiest day (24% of scans) and 12 pm to 1 pm');
    expect(tips[1].text).toContain('Table 4 grew 9%');
    expect(tips[2].text).toContain('4 reviews are waiting for a reply, one with 3 stars or less');
  });
  it('says nothing without scans', () => {
    expect(suggestions({ stats: { ...stats, total: 0 } })).toEqual([]);
  });
});

describe('draft language', () => {
  it('offers English and Bahasa Malaysia only, and keeps old Chinese drafts readable', () => {
    expect(OFFERED_LANGUAGES).toEqual(['en', 'ms']);
    expect(DRAFT_LANGUAGES.zh.name).toBe('Chinese');
  });
  it('suggests Malay for a Malay review', () => {
    expect(guessLanguage('Kopi sangat sedap dan pekerja mesra, saya akan datang lagi')).toBe('ms');
    expect(guessLanguage('Best kopi in Bangsar, and the kaya toast is perfect.')).toBe('en');
    expect(guessLanguage('')).toBe('en');
  });
});

describe('review topics (AI)', () => {
  it('keeps topics mentioned by at least two real reviews, with counts from the review numbers', () => {
    const answer = 'Here you go {"liked":[{"topic":"Kopi","reviews":[1,2,2,9]},{"topic":"Toast","reviews":[3]}],"issues":[{"topic":"Waiting time","reviews":[4,5]},{"topic":"<b>x</b>","reviews":[]}]}';
    expect(parseThemes(answer, 5)).toEqual({ liked: [{ topic: 'Kopi', count: 2 }], issues: [{ topic: 'Waiting time', count: 2 }] });
    expect(parseThemes('not json', 5)).toBeNull();
    expect(parseThemes('{"liked":[],"issues":[]}', 5)).toBeNull();
  });
  it('sends ratings and texts only, quoted as data', () => {
    const req = buildThemesRequest([{ rating: 5, comment: 'Great kopi', reviewer_name: 'Mei Ling' }], 'm');
    expect(req.messages[0].content).toContain('<reviews>');
    expect(req.messages[0].content).not.toContain('Mei Ling');
  });
});

describe('monthly email with Google reviews', () => {
  const entry = {
    company_id: 'c1', company_name: 'Kopi Corner', contact_name: 'Aisha Rahman', month: '2026-11-01',
    businesses: [{ id: 'b1', name: 'Kopi Corner Bangsar', total: 520, prev_total: 502, nfc: 330, qr: 175, best_day: { d: '2026-11-14', n: 36 }, peak_hour: 12, peak_weekday: 6, all_time_total: 2142, plates: [{ code: 'A', label: 'Counter', total: 299 }, { code: 'B', label: 'Table 4', total: 221 }] }],
  };
  const reviews = { b1: { new_reviews: 9, prev_new_reviews: 8, avg_rating: 4.4, prev_avg_rating: 4.3, low_ratings: 1, unreplied: 4, total_reviews: 214, avg_all: 4.3 } };
  const effects = { b1: { perMonthBefore: 3.3, ratio: 2.8, ratingNow: 4.3, ratingChange: 0.2, total: 214, lowUnreplied: 1 } };

  it('leads with the new reviews in the subject and the body', () => {
    const { subject, html, text } = buildMonthlySummary(entry, { reviews, effects, siteUrl: 'https://www.reviewlah.my' });
    expect(subject).toBe('November: 9 new Google reviews for Kopi Corner');
    expect(html).toContain('9 new Google reviews in November');
    expect(html).toContain('That is 2.8 times your monthly average before the plate (3.3).');
    expect(html).toContain('4 reviews are waiting for your reply</strong>, one with 3 stars or less');
    expect(html).toContain('+0.2 since your plate');
    expect(text).toContain('https://www.reviewlah.my/dashboard/reviews');
  });

  it('keeps every plate figure: taps, NFC, QR, best day, busiest time, all-time', () => {
    const { html } = buildMonthlySummary(entry, { reviews, effects, siteUrl: 'https://x' });
    for (const label of ['Plate scans', 'NFC taps', 'QR scans', 'Best day', 'Busiest day of the week', 'Busiest hour', 'All-time scans', 'Counter (A)', 'Tip of the month']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('330 (63%)');
    expect(html).toContain('175 (34%)');
  });

  it('compares with last month when there is no before-plate figure', () => {
    expect(reviewComparison(reviews.b1, null, 'October')).toBe('October: 8.');
    expect(reviewComparison(reviews.b1, { ratio: 1.05, perMonthBefore: 8 }, 'October')).toBe('October: 8.');
    expect(monthTip({ total: 0 })).toBeNull();
  });
});

import { summarizeMoney, klMonthStart } from '../lib/admin-money.js';

describe('admin money summary', () => {
  it('adds what came in this month and what Pro brings per month', () => {
    const start = klMonthStart(new Date('2026-12-11T04:00:00Z'));
    expect(start).toBe('2026-11-30T16:00:00.000Z');
    const out = summarizeMoney({
      subscriptions: [
        { status: 'active', billing_interval: 'month', provider: 'stripe', cancel_at_period_end: false },
        { status: 'active', billing_interval: 'year', provider: 'stripe', cancel_at_period_end: true },
        { status: 'past_due', billing_interval: 'month', provider: 'stripe' },
        { status: 'active', billing_interval: 'month', provider: 'manual' },
        { status: 'trialing', billing_interval: 'month', provider: 'stripe' },
      ],
      payments: [
        { status: 'succeeded', amount_cents: 15800, paid_at: '2026-12-02T01:00:00Z' },
        { status: 'succeeded', amount_cents: 2900, paid_at: '2026-11-30T15:59:00Z' },
        { status: 'refunded', amount_cents: 9900, paid_at: '2026-12-03T01:00:00Z' },
      ],
      orders: [{ status: 'paid' }, { status: 'paid' }, { status: 'shipped' }],
    }, start);
    expect(out).toEqual({ receivedCents: 15800, recurringCents: 11050, paying: 3, trialing: 1, renewalCancelled: 1, toShip: 2 });
    const perPlate = summarizeMoney({ subscriptions: [{ business_id: 'b1', status: 'active', billing_interval: 'month', provider: 'stripe' }], plateCounts: { b1: 3 } }, start);
    expect(perPlate.recurringCents).toBe(11700);
  });
});
