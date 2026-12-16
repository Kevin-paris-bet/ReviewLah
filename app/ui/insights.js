// Server-rendered blocks of the Pro insights (overview, analytics, reviews). Plain HTML and CSS.
import { plateEffect, monthlyReviews, quietPlates, QUIET_DAYS } from '../../lib/insights';
import { plateName } from '../../lib/dashboard';
import { formatDate, timeAgo } from '../../lib/time';
import { Stars, Delta } from './parts';
import { Icon } from './icons';

const fmt1 = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

function RatingChange({ change }) {
  if (change === null || change === undefined) return null;
  if (change === 0) return <span className="delta">Same</span>;
  return <span className={`delta ${change > 0 ? 'up' : 'down'}`}><span aria-hidden="true">{change > 0 ? '↑' : '↓'}</span>{change > 0 ? '+' : '−'}{fmt1(Math.abs(change))}</span>;
}

/** Google reviews per month, grey before the plate and blue with it. */
export function MonthBars({ months }) {
  const max = Math.max(1, ...months.map((m) => m.value));
  const hasBefore = months.some((m) => !m.withPlate);
  const hasWith = months.some((m) => m.withPlate);
  const summary = months.map((m) => `${m.title}: ${m.value}`).join(', ');
  return (
    <figure style={{ margin: '14px 0 0' }}>
      <figcaption className="muted" style={{ fontSize: 13 }}>New Google reviews per month</figcaption>
      <div className="mbars" role="img" aria-label={`New Google reviews per month. ${summary}`}>
        {months.map((m) => (
          <div key={m.key} className={`mbar${m.withPlate ? ' with' : ''}${m.current ? ' current' : ''}${m.plateStart && hasBefore ? ' start' : ''}`} title={`${m.title}${m.current ? ' (so far)' : ''}: ${m.value}`}>
            <span>{m.value}</span>
            <i style={{ height: `${Math.round((m.value / max) * 82)}px` }} />
          </div>
        ))}
      </div>
      <div className="mlabels" aria-hidden="true">{months.map((m) => <span key={m.key}>{m.label}{m.current ? '*' : ''}</span>)}</div>
      <div className="keyrow">
        {hasBefore && hasWith && <span><i style={{ background: '#b4c1d3' }} />Before your plate</span>}
        {hasWith && <span><i style={{ background: 'var(--blue)' }} />With your plate</span>}
        <span>* this month so far</span>
      </div>
    </figure>
  );
}

/** "Since your plate": Google reviews per month before and since the first scan, and the rating. */
export function SincePlate({ business, google }) {
  if (!google) return null;
  if (!google.linked) {
    return (
      <section className="card" aria-label="Google results">
        <h3>See what your plate does for your Google reviews</h3>
        <p className="muted" style={{ fontSize: 15 }}>Once your Google listing is connected, we compare your new Google reviews per month before and since your plate, and show your Google rating. We do it for you: approve ReviewLah when Google emails you about your listing.</p>
        <a className="btn small out" href="/dashboard/google">How it works</a>
      </section>
    );
  }
  const loc = google.location || {};
  const effect = plateEffect({ reviews: google.reviews, firstTapAt: google.firstTapAt, complete: google.complete, googleRating: loc.average_rating, googleTotal: loc.total_review_count });
  const months = monthlyReviews(google.reviews, { firstTapAt: google.firstTapAt });
  let reviewsValue;
  let reviewsSub;
  if (effect.state === 'no_tap') {
    reviewsValue = '–';
    reviewsSub = 'Counting starts with the first scan of your plate.';
  } else if (effect.state === 'early') {
    reviewsValue = String(effect.sinceCount);
    reviewsSub = `in ${effect.daysSince} ${effect.daysSince === 1 ? 'day' : 'days'}. The monthly comparison starts after 30 days.`;
  } else {
    reviewsValue = <>{fmt1(effect.perMonthSince)}<span className="unit"> /month</span></>;
    reviewsSub = effect.perMonthBefore === 0
      ? `none in the ${fmt1(effect.beforeMonths)} months before`
      : effect.perMonthBefore !== null
      ? <>was {fmt1(effect.perMonthBefore)} before {effect.ratio !== null && effect.ratio >= 1.1 && <span className="delta up">×{fmt1(effect.ratio)}</span>}</>
      : 'No review history before the plate to compare with.';
  }
  return (
    <section className="card" aria-labelledby={`since-${business.id}`}>
      <div className="row spread">
        <h3 id={`since-${business.id}`} style={{ margin: 0 }}>Since your plate</h3>
        <span className="muted" style={{ fontSize: 13 }}>{google.firstTapAt ? `first scan ${formatDate(google.firstTapAt)}` : 'no scan yet'}</span>
      </div>
      <div className="effect">
        <div className="stat">
          <span className="label">{effect.state === 'early' ? 'New Google reviews so far' : 'New Google reviews'}</span>
          <span className="num">{reviewsValue}</span>
          <span className="sub">{reviewsSub}</span>
        </div>
        <div className="stat">
          <span className="label">Google rating</span>
          <span className="num">{effect.ratingNow !== null ? <>{fmt1(effect.ratingNow)}<span style={{ color: '#e8a300', fontSize: 22 }}> ★</span></> : '–'}</span>
          <span className="sub">{effect.ratingBefore !== null && effect.state !== 'no_tap' ? <>was {fmt1(effect.ratingBefore)} <RatingChange change={effect.ratingChange} /></> : effect.total ? `${Number(effect.total).toLocaleString('en-MY')} reviews` : 'No rating yet'}</span>
        </div>
      </div>
      <MonthBars months={months} />
      <p className="hint">From your Google Business Profile{effect.total ? `, ${Number(effect.total).toLocaleString('en-MY')} reviews in total` : ''}. The plate helps, but other things can change your reviews too.</p>
    </section>
  );
}

const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** What needs the owner's attention: reviews to answer, plates that stopped being used. */
export function TodoCard({ business, google, top }) {
  const items = [];
  const waiting = google?.linked ? google.unreplied.length : 0;
  if (waiting > 0 && top) {
    items.push(
      <div className="todo" key="top">
        <span className={`ic ${Number(top.rating) <= 3 ? 'bad' : ''}`}><Icon name="chat" /></span>
        <div className="txt">
          <strong>Reply to {top.reviewer_name || 'a Google user'}</strong> <Stars rating={top.rating} /><br />
          <span className="muted">{top.comment ? `“${cut(String(top.comment), 90)}”` : 'Rating only, no text.'}{top.draft ? ' Draft ready.' : ''}</span>
        </div>
        <a className="btn small" href={`/dashboard/reviews?location=${business.id}&filter=unreplied#r-${top.id}`}>Reply</a>
      </div>,
    );
  }
  if (waiting > 1) {
    items.push(
      <div className="todo" key="more">
        <span className="ic"><Icon name="star" /></span>
        <div className="txt"><strong>{waiting - 1} more {waiting - 1 === 1 ? 'review' : 'reviews'}</strong> <span className="muted">waiting for a reply</span></div>
        <a className="btn quiet small" href={`/dashboard/reviews?location=${business.id}&filter=unreplied`}>Open</a>
      </div>,
    );
  }
  const active = business.plates.filter((p) => p.active !== false);
  const quiet = quietPlates(business.plates);
  if (quiet.length > 0 && quiet.length === active.length && active.length > 1) {
    items.push(
      <div className="todo" key="quiet-all">
        <span className="ic warn"><Icon name="alert" /></span>
        <div className="txt"><strong>No scan on any plate for {QUIET_DAYS} days.</strong> <span className="muted">Check your plates are visible and not covered.</span></div>
        <a className="btn quiet small" href={`/dashboard/locations/${business.id}`}>Check</a>
      </div>,
    );
  } else {
    for (const p of quiet) {
      items.push(
        <div className="todo" key={p.id}>
          <span className="ic warn"><Icon name="alert" /></span>
          <div className="txt"><strong>{plateName(p)}:</strong> <span className="muted">{p.last_scan_at ? `no scan since ${timeAgo(p.last_scan_at)}` : 'never scanned yet'}. Check it is still visible and not covered.</span></div>
          <a className="btn quiet small" href={`/dashboard/locations/${business.id}`}>Check</a>
        </div>,
      );
    }
  }
  // Plates registered recently and never scanned: on their way, or not tested yet. Never "all caught up".
  const fresh = active.filter((p) => !p.last_scan_at && !quiet.includes(p));
  if (fresh.length > 0) {
    items.push(
      <div className="todo" key="fresh">
        <span className="ic"><Icon name="plate" /></span>
        <div className="txt">
          <strong>{fresh.length === active.length ? `Test your ${fresh.length === 1 ? 'plate' : 'plates'} once ${fresh.length === 1 ? 'it arrives' : 'they arrive'}.` : `Test your new ${fresh.length === 1 ? 'plate' : 'plates'}.`}</strong>{' '}
          <span className="muted">Tap {fresh.length === 1 ? 'it' : 'each one'} with your phone: your Google review page should open. Your first scan appears here a few seconds later.</span>
        </div>
      </div>,
    );
  }
  if (items.length === 0 && active.length === 0) {
    items.push(
      <div className="todo" key="no-plate">
        <span className="ic warn"><Icon name="alert" /></span>
        <div className="txt"><strong>No active plate on this location yet.</strong> <span className="muted">{business.plates.length ? 'Your plates are paused.' : 'Once your plate is registered, its scans appear here.'}</span></div>
        <a className="btn quiet small" href={`/dashboard/locations/${business.id}`}>Manage</a>
      </div>,
    );
  }
  if (items.length === 0) {
    items.push(
      <div className="todo" key="ok">
        <span className="ic ok"><Icon name="check" /></span>
        <div className="txt"><strong>All caught up.</strong> <span className="muted">{google?.linked ? 'No review waiting for a reply, and ' : ''}{google?.linked ? 'every' : 'Every'} plate was tapped in the last {QUIET_DAYS} days.</span></div>
      </div>,
    );
  }
  const count = waiting + quiet.length + (fresh.length > 0 ? 1 : 0);
  return (
    <section className="card" aria-labelledby={`todo-${business.id}`}>
      <div className="row spread" style={{ marginBottom: 6 }}>
        <h3 id={`todo-${business.id}`} style={{ margin: 0 }}>To do</h3>
        {count > 0 && <span className="count-pill">{count}</span>}
      </div>
      {items}
    </section>
  );
}

/** Share of scans by plate, with the change against the period before. */
export function PlateShares({ plates }) {
  const total = plates.reduce((sum, p) => sum + (Number(p.total) || 0), 0);
  const sorted = [...plates].sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
  return (
    <div>
      {sorted.map((p) => {
        const pct = total ? Math.round(((Number(p.total) || 0) / total) * 100) : 0;
        return (
          <div className="pshare" key={p.id}>
            <div className="line">
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}><strong>{p.label || `Plate ${p.code}`}</strong>{p.active === false && <> <span className="badge off">PAUSED</span></>}</span>
              <span className="nowrap"><strong>{Number(p.total || 0).toLocaleString('en-MY')}</strong> <span className="muted">· {pct}%</span>{p.prev !== undefined && <> <Delta current={p.total} previous={p.prev} /></>}</span>
            </div>
            <div className="sharebar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
          </div>
        );
      })}
    </div>
  );
}
