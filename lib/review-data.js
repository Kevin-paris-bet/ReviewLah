// Loads what the Pro insights need for one location: imported Google reviews (date, rating, replied
// or not), the Google listing figures and the first scan of the location.
// Works with the owner's client (row level security keeps it to their own Pro locations) and with
// the service-role client used by the monthly email.
import { REVIEW_CAP } from './insights.js';

const PAGE = 1000;

async function reviewRows(client, businessId) {
  const rows = [];
  for (let from = 0; from < REVIEW_CAP; from += PAGE) {
    const { data, error } = await client.from('google_reviews')
      .select('id,rating,create_time,reply_comment')
      .eq('business_id', businessId)
      .order('create_time', { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`google_reviews: ${error.message}`);
    const page = data || [];
    // Only whether a reply exists is needed: keep the payload small in memory.
    for (const r of page) rows.push({ id: r.id, rating: r.rating, create_time: r.create_time, replied: Boolean(r.reply_comment) });
    if (page.length < PAGE) break;
  }
  return rows;
}

/** First scan of the location, or null. */
export async function firstScanAt(client, plateIds, { since = null } = {}) {
  if (!plateIds || plateIds.length === 0) return null;
  let query = client.from('scans').select('created_at').in('plate_id', plateIds);
  if (since) query = query.gte('created_at', since);
  const { data } = await query.order('created_at', { ascending: true }).limit(1);
  return data?.[0]?.created_at || null;
}

/**
 * Returns { linked, location, reviews, complete, firstTapAt, unreplied } for one location.
 * unreplied: reviews without a reply, lowest rating first then newest (ids, rating, date).
 * plateIds: the location's plates when already known (saves a query).
 */
export async function loadReviewData(client, businessId, { plateIds = null } = {}) {
  let ids = plateIds;
  if (!ids) {
    const { data } = await client.from('plates').select('id').eq('business_id', businessId);
    ids = (data || []).map((p) => p.id);
  }
  const [{ data: location }, firstTapAt] = await Promise.all([
    client.from('google_locations').select('average_rating,total_review_count,last_synced_at,sync_error').eq('business_id', businessId).maybeSingle(),
    firstScanAt(client, ids),
  ]);
  if (!location) return { linked: false, location: null, reviews: [], complete: true, firstTapAt, unreplied: [] };
  const reviews = await reviewRows(client, businessId);
  const unreplied = reviews
    .filter((r) => !r.replied)
    .sort((a, b) => (Number(a.rating) || 6) - (Number(b.rating) || 6) || String(b.create_time || '').localeCompare(String(a.create_time || '')));
  return { linked: true, location, reviews, complete: reviews.length < REVIEW_CAP, firstTapAt, unreplied };
}

/** One review with its text and draft, for the "To do" card. Null when not readable. */
export async function loadReviewDetail(client, reviewId) {
  if (!reviewId) return null;
  const [{ data: review }, { data: draft }] = await Promise.all([
    client.from('google_reviews').select('id,business_id,reviewer_name,rating,comment,create_time').eq('id', reviewId).maybeSingle(),
    client.from('review_reply_drafts').select('review_id,language,source').eq('review_id', reviewId).maybeSingle(),
  ]);
  return review ? { ...review, draft: draft || null } : null;
}
