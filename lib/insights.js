// Pro insights computed from figures the app already has: imported Google reviews (date, rating,
// reply), the first scan of a location and the scan statistics. Pure functions, no database.
// Honest by design: a review is counted from Google, a scan is never presented as a review, and
// every comparison says what it compares.
import { klDateKey, addDays, formatDay, formatMonth, weekdayName } from './time.js';

const DAY_MS = 86400000;
const MONTH_DAYS = 30.44;
/** The plate effect compares with at most this many months before the first scan. */
export const BEFORE_MONTHS = 6;
/** A plate with no scan for this many days is flagged in "To do". */
export const QUIET_DAYS = 7;
/** Reviews loaded per location (the Google import keeps at most 2,000). */
export const REVIEW_CAP = 2000;

const round1 = (x) => Math.round(x * 10) / 10;
const time = (value) => (value ? Date.parse(value) : NaN);
const average = (list) => (list.length ? list.reduce((sum, x) => sum + x, 0) / list.length : null);

function ratingsOf(reviews) {
  return reviews.map((r) => Number(r.rating)).filter((x) => x >= 1 && x <= 5);
}

/**
 * Google reviews per month before and since the first scan of the location.
 * reviews: [{ rating, create_time }]; firstTapAt: first scan of the location (ISO) or null.
 * complete: false when the import hit its cap, so the oldest reviews may be missing.
 * googleRating: the overall rating Google shows on Maps, when known.
 */
export function plateEffect({ reviews = [], firstTapAt = null, now = Date.now(), complete = true, googleRating = null, googleTotal = null } = {}) {
  const dated = reviews.filter((r) => Number.isFinite(time(r.create_time)));
  const ratingNow = googleRating !== null && googleRating !== undefined && Number(googleRating) > 0
    ? round1(Number(googleRating))
    : (average(ratingsOf(dated)) === null ? null : round1(average(ratingsOf(dated))));
  const total = googleTotal !== null && googleTotal !== undefined ? Number(googleTotal) : dated.length;
  const base = { ratingNow, total, firstTapAt };
  if (!firstTapAt || !Number.isFinite(time(firstTapAt))) return { ...base, state: 'no_tap' };

  const start = time(firstTapAt);
  const daysSince = Math.max(0, (now - start) / DAY_MS);
  const oldest = dated.length ? Math.min(...dated.map((r) => time(r.create_time))) : null;
  // When the import is capped and does not reach back far enough, compare with the months we do have.
  let windowStart = start - BEFORE_MONTHS * MONTH_DAYS * DAY_MS;
  if (!complete && oldest !== null && oldest > windowStart) windowStart = oldest;
  const beforeMonths = Math.max(0, (start - windowStart) / (MONTH_DAYS * DAY_MS));

  const before = dated.filter((r) => time(r.create_time) < start && time(r.create_time) >= windowStart);
  const since = dated.filter((r) => time(r.create_time) >= start);
  const allBefore = dated.filter((r) => time(r.create_time) < start);
  const ratingBeforeRaw = average(ratingsOf(allBefore));

  const perMonthBefore = beforeMonths >= 1 ? round1(before.length / beforeMonths) : null;
  const monthsSince = daysSince / MONTH_DAYS;
  const perMonthSince = monthsSince >= 1 ? round1(since.length / monthsSince) : null;
  const ratio = perMonthBefore && perMonthSince !== null ? round1(perMonthSince / perMonthBefore) : null;
  const ratingBefore = ratingBeforeRaw === null ? null : round1(ratingBeforeRaw);
  const ratingChange = ratingBefore !== null && ratingNow !== null ? round1(ratingNow - ratingBefore) : null;

  return {
    ...base,
    state: monthsSince < 1 ? 'early' : 'ready',
    daysSince: Math.floor(daysSince),
    sinceCount: since.length,
    beforeCount: before.length,
    beforeMonths: round1(beforeMonths),
    perMonthBefore,
    perMonthSince,
    ratio,
    ratingBefore,
    ratingChange,
  };
}

/** The last `count` calendar months (Malaysia time), oldest first, with reviews per month. */
export function monthlyReviews(reviews = [], { count = 6, now = Date.now(), firstTapAt = null } = {}) {
  const today = klDateKey(new Date(now));
  const tapMonth = firstTapAt ? klDateKey(new Date(firstTapAt)).slice(0, 7) : null;
  const months = [];
  let [y, m] = today.split('-').map(Number);
  for (let i = 0; i < count; i += 1) {
    months.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  const counts = Object.fromEntries(months.map((key) => [key, 0]));
  for (const r of reviews) {
    if (!Number.isFinite(time(r.create_time))) continue;
    const key = klDateKey(new Date(r.create_time)).slice(0, 7);
    if (key in counts) counts[key] += 1;
  }
  const current = today.slice(0, 7);
  return months.map((key) => ({
    key,
    label: formatMonth(`${key}-01`).slice(0, 3),
    title: formatMonth(`${key}-01`, { long: true }),
    value: counts[key],
    current: key === current,
    withPlate: tapMonth !== null && key >= tapMonth,
    plateStart: tapMonth !== null && key === tapMonth,
  }));
}

/** New reviews in the last `days` days and in the `days` before, with the average rating of the recent ones. */
export function reviewWindow(reviews = [], { days = 30, now = Date.now() } = {}) {
  const from = now - days * DAY_MS;
  const prevFrom = from - days * DAY_MS;
  const recent = reviews.filter((r) => time(r.create_time) >= from && time(r.create_time) <= now);
  const previous = reviews.filter((r) => time(r.create_time) >= prevFrom && time(r.create_time) < from);
  const avg = average(ratingsOf(recent));
  return { count: recent.length, previous: previous.length, average: avg === null ? null : round1(avg) };
}

/** Reply rate over every imported review. */
export function replyStats(reviews = []) {
  const total = reviews.length;
  const replied = reviews.filter((r) => r.reply_comment || r.replied).length;
  return { total, replied, unreplied: total - replied, rate: total ? Math.round((replied / total) * 100) : null };
}

/** Active plates with no scan for QUIET_DAYS days (plates registered less than QUIET_DAYS days ago are left out). */
export function quietPlates(plates = [], { now = Date.now(), days = QUIET_DAYS } = {}) {
  const limit = now - days * DAY_MS;
  return plates.filter((p) => {
    if (p.active === false) return false;
    const registered = time(p.created_at);
    if (Number.isFinite(registered) && registered > limit) return false;
    const last = time(p.last_scan_at);
    return !Number.isFinite(last) || last < limit;
  });
}

/**
 * Consecutive 7-day blocks ending today (Malaysia time), oldest first, with scans from the daily
 * series of scan_stats() and new Google reviews counted on the same days.
 */
export function weeklyTapsAndReviews(daily = [], reviews = [], { weeks = 12, today } = {}) {
  const end = today || (daily.length ? daily[daily.length - 1].d : klDateKey());
  const byDay = new Map(daily.map((d) => [String(d.d).slice(0, 10), Number(d.total) || 0]));
  const reviewDays = new Map();
  for (const r of reviews) {
    if (!Number.isFinite(time(r.create_time))) continue;
    const key = klDateKey(new Date(r.create_time));
    reviewDays.set(key, (reviewDays.get(key) || 0) + 1);
  }
  const out = [];
  for (let w = weeks - 1; w >= 0; w -= 1) {
    const start = addDays(end, -(w * 7 + 6));
    let taps = 0;
    let newReviews = 0;
    let known = 0;
    for (let i = 0; i < 7; i += 1) {
      const day = addDays(start, i);
      if (byDay.has(day)) known += 1;
      taps += byDay.get(day) || 0;
      newReviews += reviewDays.get(day) || 0;
    }
    out.push({ key: start, start, end: addDays(start, 6), label: formatDay(start), taps, reviews: newReviews, partial: known < 7 });
  }
  return out;
}

/**
 * Up to three plain-language suggestions drawn from the figures. Each one says what it is based on.
 * stats: scan_stats() result; unreplied: reviews waiting for a reply (null when Google is not connected).
 */
export function suggestions({ stats, unreplied = null, lowUnreplied = 0, plateName = (p) => p.label || p.code } = {}) {
  const out = [];
  if (!stats || !(Number(stats.total) > 0)) return out;
  const weekdays = stats.weekdays || [];
  const hours = stats.hours || [];
  let day = -1;
  weekdays.forEach((v, i) => { if ((Number(v) || 0) > (day < 0 ? 0 : Number(weekdays[day]) || 0)) day = i; });
  let hour = -1;
  hours.forEach((v, i) => { if ((Number(v) || 0) > (hour < 0 ? 0 : Number(hours[hour]) || 0)) hour = i; });
  if (day >= 0 && hour >= 0) {
    const share = Math.round(((Number(weekdays[day]) || 0) / Number(stats.total)) * 100);
    const label = (h) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'am' : 'pm'}`;
    out.push({
      key: 'peak',
      text: `${weekdayName(day + 1)} is your busiest day (${share}% of scans) and ${label(hour)} to ${label(hour + 1)} your busiest hour. Keep the plate clear and easy to reach then.`,
    });
  }
  const plates = (stats.plates || []).filter((p) => Number(p.total) >= 10);
  if (plates.length > 1) {
    const growing = plates
      .map((p) => ({ p, pct: Number(p.prev) > 0 ? Math.round(((Number(p.total) - Number(p.prev)) / Number(p.prev)) * 100) : null }))
      .filter((x) => x.pct !== null && x.pct >= 5)
      .sort((a, b) => b.pct - a.pct)[0];
    if (growing) {
      out.push({ key: 'plate', text: `${plateName(growing.p)} grew ${growing.pct}% compared with the period before. Its spot works: a plate in a similar place could help.` });
    } else {
      const sum = plates.reduce((s, p) => s + Number(p.total), 0);
      const top = [...plates].sort((a, b) => Number(b.total) - Number(a.total))[0];
      out.push({ key: 'plate', text: `${plateName(top)} brings ${Math.round((Number(top.total) / sum) * 100)}% of your scans. Put your other plates where customers wait or pay, like this one.` });
    }
  }
  if (unreplied !== null && unreplied > 0) {
    out.push({
      key: 'reply',
      text: `${unreplied} ${unreplied === 1 ? 'review is' : 'reviews are'} waiting for a reply${lowUnreplied > 0 ? `, ${lowUnreplied === 1 ? 'one' : lowUnreplied} with 3 stars or less` : ''}. Replying shows future customers that you listen.`,
      link: true,
    });
  } else if (Number(stats.qr) > Number(stats.nfc) && Number(stats.total) >= 20) {
    out.push({ key: 'qr', text: 'Most customers scan the QR code rather than tapping. Make sure the plate is well lit and not behind glass or a phone stand.' });
  }
  return out.slice(0, 3);
}

/** Very small Malay detector, used only to suggest which draft language to start with. */
const MALAY_WORDS = new Set(['yang', 'dan', 'sangat', 'sedap', 'tak', 'tidak', 'saya', 'kami', 'ini', 'itu', 'untuk', 'dengan', 'tempat', 'makanan', 'minuman', 'terima', 'kasih', 'bagus', 'boleh', 'lagi', 'datang', 'pekerja', 'harga', 'murah', 'mahal', 'best', 'lambat', 'cepat', 'mesra', 'ramah', 'servis', 'layanan', 'kedai', 'memang', 'juga', 'ada', 'tapi', 'sikit', 'banyak', 'lama', 'puas', 'hati']);
export function guessLanguage(comment) {
  const words = String(comment || '').toLowerCase().match(/[a-z]+/g) || [];
  if (words.length < 3) return 'en';
  const hits = words.filter((w) => MALAY_WORDS.has(w) && w !== 'best').length;
  return hits / words.length >= 0.2 ? 'ms' : 'en';
}

export function percentLabel(part, total) {
  const t = Number(total) || 0;
  return t ? `${Math.round(((Number(part) || 0) / t) * 100)}%` : '0%';
}
