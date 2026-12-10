import { loadDashboard, pickBusiness, plateName } from '../../../lib/dashboard';
import { groupWeekly, peakHour, peakWeekday, dayParts, dailyAverage, bestDay, share } from '../../../lib/stats';
import { formatDay, formatMonth, weekdayName, hourLabel, addDays } from '../../../lib/time';
import { Flash, Delta, Seg, ProLock, Empty, Stat } from '../../ui/parts';
import { ColumnChart, HBars, SplitBar, TableView } from '../../ui/charts';
import { gbpEnabled } from '../../../lib/env';
import { loadReviewData } from '../../../lib/review-data';
import { plateEffect, reviewWindow, replyStats, weeklyTapsAndReviews, suggestions } from '../../../lib/insights';
import { PlateShares } from '../../ui/insights';
import { SelectNav } from '../../ui/client';
import { Icon } from '../../ui/icons';

export const metadata = { title: 'Analytics' };

const PERIODS = [7, 30, 90];

function href(base, changes) {
  const params = new URLSearchParams(base);
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined || value === '') params.delete(key);
    else params.set(key, String(value));
  }
  return `/dashboard/analytics?${params.toString()}`;
}

export default async function Analytics({ searchParams }) {
  const sp = await searchParams;
  const data = await loadDashboard();
  if (data.businesses.length === 0) {
    return (
      <>
        <div className="page-head"><h1>Analytics</h1></div>
        <Empty title="No plate is linked to this email yet"><p>Analytics appear once a plate is registered with {data.user.email}.</p></Empty>
      </>
    );
  }
  const b = pickBusiness(data, sp.location, { wantPro: true });
  const days = PERIODS.includes(Number(sp.days)) ? Number(sp.days) : 30;
  const by = ['day', 'week', 'month'].includes(sp.by) ? sp.by : days === 90 ? 'week' : 'day';
  const plate = b.plates.find((p) => p.id === sp.plate) || null;
  const base = { location: b.id, days: String(days), ...(sp.by ? { by } : {}), ...(plate ? { plate: plate.id } : {}) };

  const locationPicker = data.businesses.length > 1 && (
    <SelectNav
      name="location"
      label="Location"
      value={b.id}
      params={{ days: String(days) }}
      options={data.businesses.map((x) => ({ value: x.id, text: `${x.name}${x.is_pro ? '' : ' (Basic)'}` }))}
    />
  );

  if (!b.is_pro) {
    return (
      <>
        <div className="page-head"><h1>Analytics</h1></div>
        {locationPicker && <div className="filters">{locationPicker}</div>}
        <div className="card">
          <span className="muted">Total scans, all time · {b.name}</span>
          <span className="num hero-num">{Number(b.total_scans).toLocaleString('en-MY')}</span>
          <span className="muted">Included with your plate.</span>
        </div>
        <ProLock
          businessId={b.id}
          title="See when and how your plate is used."
          text="Pro shows scans by day, week and month, NFC taps compared with QR scans, your busiest hours and days, and how each plate performs."
        />
      </>
    );
  }

  const { data: stats, error } = await data.supabase.rpc('scan_stats', { p_business_id: b.id, p_days: days, p_plate_id: plate?.id ?? null });
  if (error) throw new Error(`scan_stats: ${error.message}`);
  // Google reviews of the location (when connected) and 90 days of location-wide scans for the weekly view.
  const [reviews, stats90] = await Promise.all([
    gbpEnabled() ? loadReviewData(data.supabase, b.id, { plateIds: b.plates.map((p) => p.id) }).catch((e) => { console.error('[analytics] reviews', e?.message); return null; }) : null,
    days === 90 && !plate ? stats : data.supabase.rpc('scan_stats', { p_business_id: b.id, p_days: 90, p_plate_id: null }).then((r) => (r.error ? null : r.data)),
  ]);
  const linked = Boolean(reviews?.linked);
  const win = linked ? reviewWindow(reviews.reviews, { days }) : null;
  const replies = linked ? replyStats(reviews.reviews) : null;
  const effect = linked ? plateEffect({ reviews: reviews.reviews, firstTapAt: reviews.firstTapAt, complete: reviews.complete, googleRating: reviews.location?.average_rating, googleTotal: reviews.location?.total_review_count }) : null;
  const weeks = linked && stats90 ? weeklyTapsAndReviews(stats90.daily, reviews.reviews, { today: stats90.end }) : null;
  const lowUnreplied = linked ? reviews.unreplied.filter((r) => Number(r.rating) <= 3).length : 0;
  const tips = suggestions({ stats, unreplied: linked ? replies.unreplied : null, lowUnreplied, plateName: (p) => p.label || `Plate ${p.code}` });

  const range = `${formatDay(stats.start)} to ${formatDay(stats.end, { year: true })}`;
  const prevRange = `${formatDay(stats.prev_start)} to ${formatDay(stats.prev_end)}`;
  let points;
  let chartTitle;
  if (by === 'month') {
    chartTitle = 'Scans per month, last 12 months';
    points = stats.monthly.map((m) => ({ key: m.m, label: formatMonth(m.m).slice(0, 3), title: formatMonth(m.m, { long: true }), ...m }));
  } else if (by === 'week') {
    chartTitle = `Scans per week, ${range}`;
    points = groupWeekly(stats.daily).map((w) => ({
      key: w.start, label: w.label, title: `Week of ${formatDay(w.start)} to ${formatDay(addDays(w.start, 6))}`, ...w,
    }));
  } else {
    chartTitle = `Scans per day, ${range}`;
    points = stats.daily.map((d) => ({ key: d.d, label: formatDay(d.d), title: formatDay(d.d, { weekday: true }), ...d }));
  }
  const hour = peakHour(stats.hours);
  const weekday = peakWeekday(stats.weekdays);
  const best = bestDay(stats.daily);
  const average = dailyAverage(stats.daily);
  const parts = dayParts(stats.hours);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Analytics</h1>
          <p className="muted">{b.name}{plate ? `, ${plateName(plate)}` : ''}. Times are in Malaysia time. A scan is not a review.</p>
        </div>
        <a className="btn out small" href={`/dashboard/export?location=${b.id}&days=${days}`}><Icon name="download" /> Export CSV</a>
      </div>
      <Flash sp={sp} />

      <div className="filters">
        <Seg label="Period" items={PERIODS.map((d) => ({ href: href(base, { days: d, by: null }), text: `${d} days`, active: d === days }))} />
        {locationPicker}
        {b.plates.length > 1 && (
          <SelectNav
            name="plate"
            label="Plate"
            value={plate?.id || ''}
            params={{ location: b.id, days: String(days), ...(sp.by ? { by } : {}) }}
            options={[{ value: '', text: 'All plates' }, ...b.plates.map((p) => ({ value: p.id, text: plateName(p) }))]}
          />
        )}
      </div>

      {linked ? (
        <div className="stats">
          <Stat label={`New Google reviews, ${days} days`} value={win.count}>
            <span className="sub"><Delta current={win.count} previous={win.previous} /> vs {win.previous} the {days} days before</span>
          </Stat>
          <Stat label="Google rating" value={effect.ratingNow !== null ? `${effect.ratingNow.toFixed(1)} ★` : '–'}>
            <span className="sub">{effect.ratingChange !== null && effect.state !== 'no_tap' ? `${effect.ratingChange > 0 ? '+' : effect.ratingChange < 0 ? '−' : ''}${Math.abs(effect.ratingChange).toFixed(1)} since your plate` : `${Number(effect.total || 0).toLocaleString('en-MY')} reviews on Google`}</span>
          </Stat>
          <Stat label="Reviews replied" value={replies.rate === null ? '–' : `${replies.rate}%`}>
            <span className="sub">{replies.unreplied > 0 ? <>{replies.unreplied} waiting · <a href={`/dashboard/reviews?location=${b.id}&filter=unreplied`}>Reply</a></> : 'All caught up'}</span>
          </Stat>
          <Stat label={`Scans, last ${days} days`} value={stats.total.toLocaleString('en-MY')}>
            <span className="sub"><Delta current={stats.total} previous={stats.prev.total} /> vs {stats.prev.total} ({prevRange})</span>
          </Stat>
        </div>
      ) : (
      <div className="stats">
        <Stat label={`Scans, last ${days} days`} value={stats.total.toLocaleString('en-MY')}>
          <span className="sub"><Delta current={stats.total} previous={stats.prev.total} /> vs {stats.prev.total} ({prevRange})</span>
        </Stat>
        <Stat label="Average per day" value={average} sub={best ? `Best day: ${formatDay(best.d, { weekday: true })} (${best.total})` : 'No scans yet'} />
        <Stat label="NFC taps" value={stats.nfc.toLocaleString('en-MY')}>
          <span className="sub"><Delta current={stats.nfc} previous={stats.prev.nfc} /> {share(stats.nfc, stats.total)}% of scans</span>
        </Stat>
        <Stat label="QR scans" value={stats.qr.toLocaleString('en-MY')}>
          <span className="sub"><Delta current={stats.qr} previous={stats.prev.qr} /> {share(stats.qr, stats.total)}% of scans</span>
        </Stat>
      </div>
      )}

      <section className="card" style={{ marginTop: 16 }} aria-labelledby="over-time">
        <div className="card-head">
          <h2 id="over-time">{chartTitle}</h2>
          <Seg label="Group by" items={['day', 'week', 'month'].map((g) => ({ href: href(base, { by: g }), text: g[0].toUpperCase() + g.slice(1), active: g === by }))} />
        </div>
        <ColumnChart points={points} caption={chartTitle} firstColumn={by === 'day' ? 'Day' : by === 'week' ? 'Week' : 'Month'} />
        {by === 'week' && points.some((p) => p.partial) && <p className="hint">Lighter bars are weeks cut by the start or the end of the period.</p>}
        {linked && stats.total > 0 && <p className="hint">Average {average} scans a day{best ? `. Best day: ${formatDay(best.d, { weekday: true })} (${best.total})` : ''}.</p>}
      </section>

      <div className="grid2">
        {weeks && (
          <section className="card" aria-labelledby="weekly">
            <h2 id="weekly">Scans and new reviews, week by week</h2>
            <p className="muted">The last 12 weeks, all plates of {b.name}. Reviews come from Google.</p>
            <p className="legend" style={{ marginTop: 10 }}><span><i className="k-nfc" />Plate scans</span><span><i className="k-rev" />New Google reviews</span></p>
            <div className="wbars" role="img" aria-label={`Scans per week: ${weeks.map((w) => `${w.label} ${w.taps}`).join(', ')}`}>
              {(() => {
                const max = Math.max(1, ...weeks.map((w) => w.taps));
                return weeks.map((w) => (
                  <div key={w.key} className={`wbar${w.partial ? ' partial' : ''}`} title={`Week of ${formatDay(w.start)}: ${w.taps} scans, ${w.reviews} new reviews`}>
                    <span>{w.taps}</span>
                    <i style={{ height: `${Math.round((w.taps / max) * 120)}px` }} />
                  </div>
                ));
              })()}
            </div>
            <div className="wrev" aria-hidden="true">
              {weeks.map((w, i) => (
                <span key={w.key}><b>{w.reviews}</b>{i % 3 === 0 ? w.label : '\u00a0'}</span>
              ))}
            </div>
            <TableView columns={['Week of', 'Scans', 'New reviews']} rows={weeks.map((w) => [formatDay(w.start), w.taps, w.reviews])} />
          </section>
        )}

        <section className="card" aria-labelledby="tips">
          <h2 id="tips">What to do this week</h2>
          {tips.length === 0 ? (
            <p className="muted">Suggestions appear here once your plates have scans in this period.</p>
          ) : (
            <ol className="tips">
              {tips.map((t, i) => (
                <li key={t.key}><span className="no">{i + 1}</span><span>{t.text}{t.link && <> <a href={`/dashboard/reviews?location=${b.id}&filter=unreplied`}><strong>Reply now</strong></a></>}</span></li>
              ))}
            </ol>
          )}
          <p className="hint">Based on your scans{linked ? ' and Google reviews' : ''}, {range}.</p>
        </section>

        <section className="card" aria-labelledby="split">
          <h2 id="split">How customers open your review page</h2>
          <p className="muted">NFC taps and QR scans, {range}.</p>
          <SplitBar nfc={stats.nfc} qr={stats.qr} other={0} />
          {stats.other > 0 && <p className="hint">{`Also ${stats.other} ${stats.other === 1 ? 'opening' : 'openings'} from a shared or typed link, included in your total scans.`}</p>}
        </section>

        {!plate && stats.plates.length > 1 && (
          <section className="card" aria-labelledby="by-plate">
            <div className="card-head" style={{ marginBottom: 4 }}>
              <h2 id="by-plate">{`Plates, last ${days} days`}</h2>
              <a className="btn quiet small" href={`/dashboard/compare?days=${days}`}>Compare</a>
            </div>
            <PlateShares plates={stats.plates} />
          </section>
        )}

        <section className="card" aria-labelledby="weekdays" style={((weeks ? 1 : 0) + 2 + (!plate && stats.plates.length > 1 ? 1 : 0)) % 2 === 0 ? { gridColumn: '1 / -1' } : undefined}>
          <h2 id="weekdays">Busiest days of the week</h2>
          <p className="muted">{weekday ? `${weekday.name} is your busiest day (${weekday.count} scans).` : 'No scans in this period yet.'}</p>
          <HBars
            caption="Scans by day of the week"
            tableHead={['Day', 'Scans']}
            rows={stats.weekdays.map((value, i) => ({ key: i, label: weekdayName(i + 1, true), title: weekdayName(i + 1), value }))}
          />
        </section>
      </div>

      <section className="card" aria-labelledby="hours">
        <h2 id="hours">Busiest hours</h2>
        <p className="muted">
          {hour ? `Your busiest hour is ${hour.label} (${hour.count} scans). Keep the plate visible and easy to reach at that time.` : 'No scans in this period yet.'}
        </p>
        <ColumnChart
          single
          labelEvery={3}
          firstColumn="Hour"
          caption="Scans by hour of the day, Malaysia time"
          points={stats.hours.map((total, h) => ({ key: h, label: hourLabel(h), title: `${hourLabel(h)} to ${hourLabel(h + 1)}`, total }))}
        />
        <div style={{ marginTop: 18 }}>
          <HBars
            caption="Scans by part of the day"
            highlightTop
            tableHead={['Part of the day', 'Scans']}
            rows={parts.map((p) => ({ key: p.key, label: p.label, title: `${p.label} (${p.range})`, value: p.count }))}
          />
        </div>
      </section>
    </>
  );
}
