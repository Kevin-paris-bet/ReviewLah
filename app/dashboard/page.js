import { loadDashboard, plateName } from '../../lib/dashboard';
import { timeAgo, formatDate, klParts } from '../../lib/time';
import { gbpEnabled } from '../../lib/env';
import { loadReviewData, loadReviewDetail } from '../../lib/review-data';
import { reviewWindow } from '../../lib/insights';
import { SincePlate, TodoCard, PlateShares } from '../ui/insights';
import { OrderProgress } from '../ui/order';
import { adminClient } from '../../lib/supabase/admin';
import { PRO_FEATURES, PRO_PRICES } from '../../lib/plans';
import { Flash, PlanBadge, Delta, Empty, Stat } from '../ui/parts';
import { Icon } from '../ui/icons';

export const metadata = { title: 'Overview' };

function NoPlates({ email }) {
  return (
    <Empty title="No plate is linked to this email yet">
      <p>You are logged in as <strong>{email}</strong>. Your dashboard appears as soon as a plate is registered with this address.</p>
      <p>Ordered with another email? Log out and log in with that one. Otherwise, <a href="/dashboard/help">contact us</a> and we link your plate.</p>
    </Empty>
  );
}

function greeting(name) {
  const hour = klParts().hour;
  const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const first = String(name || '').trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

// Everything a Pro location's overview needs. A failure here never breaks the page: the block is left out.
async function proInsights(data, b, google) {
  const [stats, reviews] = await Promise.all([
    data.supabase.rpc('scan_stats', { p_business_id: b.id, p_days: 30, p_plate_id: null }).then((r) => (r.error ? null : r.data)),
    google ? loadReviewData(data.supabase, b.id, { plateIds: b.plates.map((p) => p.id) }).catch((e) => { console.error('[overview] reviews', e?.message); return null; }) : null,
  ]);
  const top = reviews?.linked && reviews.unreplied.length ? await loadReviewDetail(data.supabase, reviews.unreplied[0].id).catch(() => null) : null;
  return { stats, reviews, top };
}

// Orders of this customer still on their way (paid or shipped) for locations not scanned yet.
// Orders are not readable with the owner's key: read on the server, filtered by the owner's company.
async function openOrders(data) {
  const companyId = data.company?.id;
  // Locations with a plate that has never been scanned (a test order whose plates were removed shows nothing).
  const waiting = data.businesses.filter((b) => !b.last_scan_at && b.plates.length > 0).map((b) => b.id);
  const admin = adminClient();
  if (!companyId || waiting.length === 0 || !admin) return {};
  const { data: rows } = await admin.from('orders')
    .select('id,status,plan,quantity,business_id,tracking,paid_at,shipped_at')
    .eq('company_id', companyId).in('business_id', waiting).in('status', ['paid', 'shipped'])
    .order('paid_at', { ascending: false });
  const out = {};
  for (const o of rows || []) if (!out[o.business_id]) out[o.business_id] = o;
  return out;
}

export default async function Overview({ searchParams }) {
  const sp = await searchParams;
  const data = await loadDashboard();
  const { businesses } = data;
  const basic = businesses.filter((b) => !b.is_pro);
  const many = businesses.length > 1;
  const google = gbpEnabled();
  const orders = await openOrders(data).catch(() => ({}));
  const insights = Object.fromEntries(await Promise.all(
    businesses.filter((b) => b.is_pro).map(async (b) => [b.id, await proInsights(data, b, google)]),
  ));

  return (
    <>
      <div className="page-head">
        <div>
          <p className="greet">{greeting(data.company?.contact_name)}</p>
          <h1>Your business, at a glance.</h1>
          <p className="muted">A scan means someone tapped or scanned your plate. It does not prove that a review was posted.</p>
        </div>
      </div>
      <Flash sp={sp} />

      {businesses.length === 0 && <NoPlates email={data.user.email} />}

      {businesses.length > 0 && (
        <div className="card total-strip">
          <div>
            <span className="muted">{`Total scans, all time${many ? ', all locations' : ''}`}</span>
            <span className="num" style={{ display: 'block' }}>{data.totalScans.toLocaleString('en-MY')}</span>
          </div>
          <span className="muted">
            {data.lastScanAt ? `Last scan ${timeAgo(data.lastScanAt)}.` : 'No scan yet. Place your plate where customers pay or wait.'}
            {many ? ` ${businesses.length} locations, ${data.plates.length} plates.` : data.plates.length > 1 ? ` ${data.plates.length} plates.` : ''}
          </span>
        </div>
      )}

      {businesses.map((b) => (b.is_pro ? (
        <ProLocation key={b.id} b={b} info={insights[b.id]} google={google} order={orders[b.id]} />
      ) : (
        <div key={b.id}>
        {orders[b.id] && <OrderProgress order={orders[b.id]} business={b} googleEnabled={google} />}
        <section className="card" aria-label={b.name}>
          <div className="card-head">
            <div>
              <h2>{b.name}</h2>
              <PlanBadge pro={b.is_pro} />
              {b.address && <span className="muted"> {b.address}</span>}
            </div>
            <a className="btn out small" href={`/dashboard/locations/${b.id}`}>Manage</a>
          </div>

          <div className={`stats ${b.is_pro ? 'three' : 'two'}`}>
            <div className="stat">
              <span className="label">Total scans, all time</span>
              <span className="num">{Number(b.total_scans).toLocaleString('en-MY')}</span>
              <span className="sub">{b.last_scan_at ? `Last scan ${timeAgo(b.last_scan_at)}` : 'No scan yet'}</span>
            </div>
            {b.is_pro && b.recent && (
              <>
                <div className="stat">
                  <span className="label">Last 7 days</span>
                  <span className="num">{b.recent.d7}</span>
                  <span className="sub"><Delta current={b.recent.d7} previous={b.recent.d7_prev} /> vs the 7 days before</span>
                </div>
                <div className="stat">
                  <span className="label">Last 30 days</span>
                  <span className="num">{b.recent.d30}</span>
                  <span className="sub"><Delta current={b.recent.d30} previous={b.recent.d30_prev} /> vs the 30 days before</span>
                </div>
              </>
            )}
            {!b.is_pro && (
              <div className="stat">
                <span className="label">Plates</span>
                <span className="num">{b.plates.length}</span>
                <span className="sub">{b.plates.filter((p) => p.active).length} active</span>
              </div>
            )}
          </div>

          <div style={{ marginTop: 14 }}>
            {b.plates.map((p) => (
              <div className="plate" key={p.id}>
                <div className="who">
                  <strong>{plateName(p)}</strong>
                  <span className="muted">
                    {!p.active && <span className="badge off">PAUSED</span>}{' '}
                    {p.last_scan_at ? `Last scan ${timeAgo(p.last_scan_at)}` : `Registered ${formatDate(p.created_at)}`}
                  </span>
                </div>
                <div className="count">
                  <span className="num">{Number(p.total_scans).toLocaleString('en-MY')}</span>
                  <span className="muted">scans</span>
                </div>
              </div>
            ))}
            {b.plates.length === 0 && <p className="muted">No plate registered for this location yet.</p>}
          </div>

          {b.is_pro ? (
            <div className="row" style={{ marginTop: 12 }}>
              <a className="btn small" href={`/dashboard/analytics?location=${b.id}`}><Icon name="chart" /> View analytics</a>
              <a className="btn out small" href={`/dashboard/links?location=${b.id}`}><Icon name="link" /> Links page</a>
            </div>
          ) : null}
        </section>
        </div>
      )))}

      {basic.length > 0 && (
        <section className="card blue" aria-label="ReviewLah Pro">
          <span className="badge">OPTIONAL PRO</span>
          <h2 style={{ marginTop: 10 }}>Want to see what is behind the scans?</h2>
          <ul className="checks">
            {PRO_FEATURES.slice(0, 4).map((f) => <li key={f}>{f}</li>)}
          </ul>
          <p className="muted">
            {PRO_PRICES.month.short} or {PRO_PRICES.year.short} per location. Your plate works the same with or without it.
          </p>
          <a className="btn out small" href="/dashboard/billing">See what Pro adds</a>
        </section>
      )}
    </>
  );
}

function ProLocation({ b, info, google, order }) {
  const stats = info?.stats;
  const reviews = info?.reviews;
  const win = reviews?.linked ? reviewWindow(reviews.reviews) : null;
  const plates = stats?.plates?.length ? stats.plates : b.plates.map((p) => ({ ...p, total: p.total_scans }));
  return (
    <section aria-label={b.name}>
      <div className="loc-head">
        <div className="who">
          <h2>{b.name}</h2>
          <PlanBadge pro />
          <span className="muted" style={{ fontSize: 13 }}>
            {b.plates.length} {b.plates.length === 1 ? 'plate' : 'plates'}{b.last_scan_at ? ` · last scan ${timeAgo(b.last_scan_at)}` : ''}
          </span>
        </div>
        <a className="btn out small" href={`/dashboard/locations/${b.id}`}>Manage</a>
      </div>

      {order && <OrderProgress order={order} business={b} googleEnabled={google} googleLinked={Boolean(reviews?.linked)} />}
      {google && <SincePlate business={b} google={reviews} />}
      <TodoCard business={b} google={reviews} top={info?.top} />

      <section className="card" aria-labelledby={`last30-${b.id}`}>
        <h3 id={`last30-${b.id}`}>Last 30 days</h3>
        <div className="stats two">
          <Stat label="Plate scans" value={(stats ? stats.total : b.recent?.d30 ?? 0).toLocaleString('en-MY')}>
            <span className="sub"><Delta current={stats ? stats.total : b.recent?.d30} previous={stats ? stats.prev.total : b.recent?.d30_prev} /> vs the 30 days before</span>
          </Stat>
          {win ? (
            <Stat label="New Google reviews" value={win.count}>
              <span className="sub"><Delta current={win.count} previous={win.previous} /> vs the 30 days before</span>
            </Stat>
          ) : (
            <Stat label="Last 7 days" value={b.recent?.d7 ?? 0}>
              <span className="sub"><Delta current={b.recent?.d7} previous={b.recent?.d7_prev} /> vs the 7 days before</span>
            </Stat>
          )}
        </div>
        {plates.length > 0 ? (
          <div style={{ marginTop: 12 }}>
            {plates.length > 1 && <p className="muted" style={{ margin: '0 0 2px', fontSize: 13 }}>{`Scans by plate${stats ? ', last 30 days' : ', all time'}`}</p>}
            <PlateShares plates={plates} />
          </div>
        ) : <p className="muted" style={{ marginTop: 12 }}>No plate registered for this location yet.</p>}
        <div className="row" style={{ marginTop: 14 }}>
          <a className="btn small" href={`/dashboard/analytics?location=${b.id}`}><Icon name="chart" /> View analytics</a>
          <a className="btn out small" href={`/dashboard/links?location=${b.id}`}><Icon name="link" /> Links page</a>
        </div>
      </section>
    </section>
  );
}
