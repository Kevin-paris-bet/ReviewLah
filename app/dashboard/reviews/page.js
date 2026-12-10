import { notFound } from 'next/navigation';
import { loadDashboard, pickBusiness } from '../../../lib/dashboard';
import { gbpEnabled, anthropicConfig } from '../../../lib/env';
import { formatDate, timeAgo } from '../../../lib/time';
import { DRAFT_LANGUAGES, OFFERED_LANGUAGES } from '../../../lib/ai/drafts';
import { reviewThemes } from '../../../lib/ai/themes';
import { loadReviewData } from '../../../lib/review-data';
import { plateEffect, reviewWindow, guessLanguage } from '../../../lib/insights';
import { Flash, Seg, ProLock, Empty, Stars, Confirm } from '../../ui/parts';
import { HBars } from '../../ui/charts';
import { Submit, SelectNav } from '../../ui/client';
import { Icon } from '../../ui/icons';
import { refreshReviews } from '../google/actions';
import { generateDraft, saveDraft, discardDraft, publishReply, deleteReply } from './actions';

export const metadata = { title: 'Reviews' };

const PAGE = 20;
const FILTERS = [['unreplied', 'To reply'], ['replied', 'Replied'], ['all', 'All'], ['low', '1 to 3 stars']];

function AiButtons({ review, back, suggested, label }) {
  return (
    <form action={generateDraft} className="ai-row">
      <input type="hidden" name="review_id" value={review.id} />
      <input type="hidden" name="back" value={back} />
      <span className="muted">{label}</span>
      {OFFERED_LANGUAGES.map((code) => (
        <Submit key={code} name="language" value={code} className={`btn small${code === suggested ? '' : ' out'}`} pending="Writing…">
          <Icon name="spark" /> {DRAFT_LANGUAGES[code].label}
        </Submit>
      ))}
    </form>
  );
}

function ReplyForm({ review, back, editing = false }) {
  const draft = review.draft;
  const initial = editing ? review.reply_comment : draft?.body || '';
  return (
    <form style={{ marginTop: 10 }}>
      <input type="hidden" name="review_id" value={review.id} />
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="language" value={draft?.language || 'en'} />
      <div className="field">
        <label htmlFor={`body-${review.id}`}>
          {editing ? 'Your reply' : draft ? `Draft${draft.source === 'ai' ? ` written by AI in ${DRAFT_LANGUAGES[draft.language]?.name || 'English'}` : ''}: edit it as you like` : 'Your reply'}
        </label>
        <textarea id={`body-${review.id}`} name="body" defaultValue={initial} maxLength={4000} required placeholder="Thank the customer and answer what they wrote." />
        <p className="hint">Nothing is posted until you press “Approve and publish”. The reply is public on Google, under your business name.</p>
      </div>
      <div className="row">
        <Submit formAction={publishReply} pending="Publishing…">{editing ? 'Approve and update on Google' : 'Approve and publish on Google'}</Submit>
        {!editing && <Submit formAction={saveDraft} className="btn out">Save draft</Submit>}
      </div>
    </form>
  );
}

function Unreplied({ review, back, ai, priority }) {
  const draft = review.draft;
  const suggested = guessLanguage(review.comment);
  return (
    <>
      {draft ? (
        <>
          <div className="draft-box">
            <span className="muted">{draft.source === 'ai' ? `AI draft · ${DRAFT_LANGUAGES[draft.language]?.name || 'English'}` : 'Your saved draft'}</span>
            {draft.body}
          </div>
          <details className="open-reply">
            <summary className="btn small" style={{ marginTop: 10 }}>Review and publish</summary>
            <ReplyForm review={review} back={back} />
          </details>
          <div className="row" style={{ marginTop: 4 }}>
            {ai && <AiButtons review={review} back={back} suggested={draft.language} label="New AI draft:" />}
            <form action={discardDraft} style={{ marginTop: 10 }}>
              <input type="hidden" name="review_id" value={review.id} />
              <input type="hidden" name="back" value={back} />
              <Submit className="btn quiet small">Discard draft</Submit>
            </form>
          </div>
        </>
      ) : (
        <>
          {ai && <AiButtons review={review} back={back} suggested={suggested} label={priority ? 'Write a reply with AI:' : 'AI reply:'} />}
          <details className="open-reply">
            <summary className="btn quiet small" style={{ marginTop: 6 }}>Write it myself</summary>
            <ReplyForm review={review} back={back} />
          </details>
        </>
      )}
    </>
  );
}

// "To reply" lists the lowest ratings first, then the newest, so the review that needs care comes first.
async function unrepliedPage(supabase, businessId, offset) {
  const { data: rows, error } = await supabase.from('google_reviews')
    .select('id,reviewer_name,rating,comment,create_time,update_time,reply_comment,reply_update_time')
    .eq('business_id', businessId)
    .is('reply_comment', null)
    .order('rating', { ascending: true })
    .order('create_time', { ascending: false })
    .range(offset, offset + PAGE - 1);
  if (error) throw new Error(`google_reviews: ${error.message}`);
  const ids = (rows || []).map((r) => r.id);
  const { data: drafts } = ids.length
    ? await supabase.from('review_reply_drafts').select('review_id,body,language,source,updated_at').in('review_id', ids)
    : { data: [] };
  const byId = new Map((drafts || []).map((d) => [d.review_id, d]));
  return (rows || []).map((r) => ({ ...r, draft: byId.get(r.id) || null }));
}

export default async function Reviews({ searchParams }) {
  if (!gbpEnabled()) notFound();
  const sp = await searchParams;
  const data = await loadDashboard();
  if (data.businesses.length === 0) {
    return (
      <>
        <div className="page-head"><h1>Reviews</h1></div>
        <Empty title="No plate is linked to this email yet"><p>Reviews appear once a plate is registered with {data.user.email}.</p></Empty>
      </>
    );
  }
  const b = pickBusiness(data, sp.location, { wantPro: true });
  const offset = Math.max(0, Number(sp.offset) || 0);
  const picker = data.businesses.length > 1 && (
    <SelectNav name="location" label="Location" value={b.id}
      options={data.businesses.map((x) => ({ value: x.id, text: `${x.name}${x.is_pro ? '' : ' (Basic)'}` }))} />
  );
  const head = (
    <div className="page-head">
      <div>
        <h1>Reviews</h1>
        <p className="muted">Google reviews of {b.name}. Reviews are what customers posted on Google; scans are counted separately in Analytics.</p>
      </div>
      <a className="btn out small" href="/dashboard/google">Google connection</a>
    </div>
  );

  if (!b.is_pro) {
    return (
      <>
        {head}
        {picker && <div className="filters">{picker}</div>}
        <ProLock businessId={b.id} title="See new Google reviews and reply faster."
          text="With Pro and your Google Business Profile connected, new reviews appear here, you get an alert by email, and you can prepare replies in English or Bahasa Malaysia. You approve every reply before it is published." />
      </>
    );
  }

  const { data: status } = await data.supabase.rpc('google_status');
  const link = (status?.locations || []).find((l) => l.business_id === b.id);
  if (!link) {
    return (
      <>
        {head}
        <Flash sp={sp} />
        {picker && <div className="filters">{picker}</div>}
        <div className="card">
          <h2>Connect Google to see your reviews here</h2>
          <p className="muted" style={{ fontSize: 15 }}>
            Link the Google Business Profile listing of {b.name}. You sign in on Google’s own page; ReviewLah never sees your Google password, and nothing is published without your approval.
          </p>
          <a className="btn" href="/dashboard/google">Set up the Google connection</a>
        </div>
      </>
    );
  }

  // Counts first (one call), then the page of reviews for the chosen tab.
  const { data: counts0, error: countError } = await data.supabase.rpc('review_inbox', { p_business_id: b.id, p_filter: 'all', p_limit: 1, p_offset: 0 });
  if (countError) throw new Error(`review_inbox: ${countError.message}`);
  const known = FILTERS.some(([key]) => key === sp.filter);
  const filter = known ? sp.filter : (Number(counts0.unreplied) > 0 ? 'unreplied' : 'all');
  let rows;
  let matching;
  if (filter === 'unreplied') {
    rows = await unrepliedPage(data.supabase, b.id, offset);
    matching = Number(counts0.unreplied);
  } else {
    const { data: inbox, error } = await data.supabase.rpc('review_inbox', { p_business_id: b.id, p_filter: filter, p_limit: PAGE, p_offset: offset });
    if (error) throw new Error(`review_inbox: ${error.message}`);
    rows = inbox.rows;
    matching = Number(inbox.matching);
  }
  const [facts, themes] = await Promise.all([
    loadReviewData(data.supabase, b.id, { plateIds: b.plates.map((p) => p.id) }).catch(() => null),
    reviewThemes(data.supabase, b.id).catch(() => null),
  ]);
  const effect = facts?.linked ? plateEffect({ reviews: facts.reviews, firstTapAt: facts.firstTapAt, complete: facts.complete, googleRating: link.average_rating, googleTotal: link.total_review_count }) : null;
  const win = facts?.linked ? reviewWindow(facts.reviews) : null;

  const ai = Boolean(anthropicConfig().apiKey);
  const query = (changes) => {
    const params = new URLSearchParams({ location: b.id, filter, ...(offset ? { offset: String(offset) } : {}) });
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === '' || value === 0) params.delete(key);
      else params.set(key, String(value));
    }
    return `/dashboard/reviews?${params.toString()}`;
  };
  const back = query({});
  const total = Number(counts0.total);
  const counts = { all: total, unreplied: Number(counts0.unreplied), low: Number(counts0.low), replied: total - Number(counts0.unreplied) };
  const rating = link.average_rating ? Number(link.average_rating) : counts0.average ? Number(counts0.average) : null;
  const googleTotal = link.total_review_count ? Number(link.total_review_count) : total;

  return (
    <>
      {head}
      <Flash sp={sp} />

      <div className="filters">
        {picker}
        <form action={refreshReviews}>
          <input type="hidden" name="business_id" value={b.id} />
          <input type="hidden" name="back" value="reviews" />
          <Submit className="btn out small" pending="Updating…">Refresh now</Submit>
        </form>
        <span className="muted">{link.last_synced_at ? `Updated ${timeAgo(link.last_synced_at)}` : 'Import in progress'}</span>
      </div>
      {link.sync_error && <div className="warn">{link.sync_error}</div>}

      <section className="card" aria-label="Google rating">
        <div className="rating-top">
          <span className="big">{rating ? rating.toFixed(1) : '–'}</span>
          <div style={{ minWidth: 0 }}>
            {rating && <Stars rating={Math.round(rating)} />}
            <div className="muted" style={{ fontSize: 13 }}>{googleTotal.toLocaleString('en-MY')} {googleTotal === 1 ? 'review' : 'reviews'} on Google{link.average_rating ? '' : ' (imported)'}</div>
            {effect && effect.ratingChange !== null && effect.state !== 'no_tap' && (
              <span className={`delta ${effect.ratingChange > 0 ? 'up' : effect.ratingChange < 0 ? 'down' : ''}`} style={{ marginTop: 4 }}>
                {effect.ratingChange > 0 ? '+' : effect.ratingChange < 0 ? '−' : ''}{Math.abs(effect.ratingChange).toFixed(1)} since your plate
              </span>
            )}
          </div>
        </div>
        <div className="rating-foot">
          <span>Last 30 days: <strong>{win ? win.count : 0} new</strong>{win?.average !== null && win?.average !== undefined ? <>, average <strong>{win.average.toFixed(1)}</strong></> : ''}</span>
          <span>{counts.unreplied > 0 ? `${counts.unreplied} waiting for a reply` : 'All caught up'}</span>
        </div>
        {total > 0 && (
          <details className="tableview">
            <summary>Ratings breakdown</summary>
            <div style={{ marginTop: 10 }}>
              <HBars caption="Reviews by star rating" highlightTop={false} tableHead={['Rating', 'Reviews']}
                rows={[5, 4, 3, 2, 1].map((s) => ({ key: s, label: `${s} ${s === 1 ? 'star' : 'stars'}`, value: Number(counts0.by_rating?.[s - 1]) || 0 }))} />
            </div>
          </details>
        )}
      </section>

      {themes && (
        <section className="card" aria-labelledby="themes">
          <h2 id="themes" style={{ marginBottom: 2 }}>What customers say</h2>
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>Summary by AI of your {themes.basedOn} reviews with text from the last 90 days. Numbers are reviews that mention the topic.</p>
          {themes.liked.length > 0 && (
            <>
              <div className="theme-label good">Customers love</div>
              <div className="chips">{themes.liked.map((t) => <span key={t.topic} className="chip good">{`${t.topic} · ${t.count}`}</span>)}</div>
            </>
          )}
          {themes.issues.length > 0 && (
            <>
              <div className="theme-label bad">Could be better</div>
              <div className="chips">{themes.issues.map((t) => <span key={t.topic} className="chip bad">{`${t.topic} · ${t.count}`}</span>)}</div>
            </>
          )}
        </section>
      )}

      <div className="filters">
        <Seg label="Filter" items={FILTERS.map(([key, name]) => ({ href: query({ filter: key, offset: null }), text: `${name} (${counts[key]})`, active: key === filter }))} />
      </div>

      <section className="card" aria-label="Reviews">
        {rows.length === 0 && (
          <p className="muted">
            {total === 0 ? 'No review imported yet. New reviews appear here a few minutes after they are posted on Google.'
              : filter === 'unreplied' ? 'All caught up: every review has a reply.' : 'No review matches this filter.'}
          </p>
        )}
        {rows.map((r, index) => {
          const priority = filter === 'unreplied' && Number(r.rating) <= 3;
          return (
            <article className="review" key={r.id} id={`r-${r.id}`}>
              <div className="row spread">
                <div style={{ minWidth: 0 }}>
                  <Stars rating={r.rating} /> <strong>{r.reviewer_name || 'Google user'}</strong>
                  <div className="muted">{r.create_time ? formatDate(r.create_time) : ''}{r.update_time && r.create_time && r.update_time.slice(0, 10) !== r.create_time.slice(0, 10) ? `, edited ${formatDate(r.update_time)}` : ''}</div>
                </div>
                {r.reply_comment ? <span className="badge on">REPLIED</span>
                  : priority && index === 0 && offset === 0 ? <span className="badge off">REPLY FIRST</span>
                    : r.draft ? <span className="badge wait">DRAFT</span> : <span className="badge plain">NO REPLY YET</span>}
              </div>
              {r.comment ? <div className="quote">{r.comment}</div> : <p className="muted" style={{ marginTop: 8 }}>Rating only, no text.</p>}

              {r.reply_comment ? (
                <>
                  <div className="reply">
                    <span className="muted">Your reply{r.reply_update_time ? `, ${formatDate(r.reply_update_time)}` : ''}</span>
                    <div>{r.reply_comment}</div>
                  </div>
                  <div className="row">
                    <details>
                      <summary className="btn out small" style={{ display: 'inline-flex', listStyle: 'none' }}>Edit reply</summary>
                      <ReplyForm review={r} back={back} editing />
                    </details>
                    <Confirm summary="Delete reply">
                      <p>Removes your reply from Google. The customer’s review stays.</p>
                      <form action={deleteReply}>
                        <input type="hidden" name="review_id" value={r.id} />
                        <input type="hidden" name="back" value={back} />
                        <Submit className="btn danger small" pending="Deleting…">Yes, delete my reply</Submit>
                      </form>
                    </Confirm>
                  </div>
                </>
              ) : (
                <Unreplied review={r} back={back} ai={ai} priority={priority} />
              )}
            </article>
          );
        })}

        {(offset > 0 || offset + PAGE < matching) && (
          <div className="row spread" style={{ marginTop: 12 }}>
            <span className="muted">{offset + 1} to {Math.min(offset + PAGE, matching)} of {matching}</span>
            <div className="row">
              {offset > 0 && <a className="btn out small" href={query({ offset: Math.max(0, offset - PAGE) })}>Previous</a>}
              {offset + PAGE < matching && <a className="btn out small" href={query({ offset: offset + PAGE })}>More</a>}
            </div>
          </div>
        )}
      </section>
      {!ai && <p className="muted">AI drafts are not switched on yet. You can write your replies here and publish them once approved.</p>}
    </>
  );
}
