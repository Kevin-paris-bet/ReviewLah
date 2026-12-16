// "Your order": where a plate ordered on the site stands, shown on the overview until its first scan.
import { formatDate } from '../../lib/time';
import { isPlaceholderReviewUrl } from '../../lib/orders';
import { Icon } from './icons';

function Step({ done, current, title, children }) {
  return (
    <li className={`ostep${done ? ' done' : ''}${current ? ' current' : ''}`}>
      <span className="dot" aria-hidden="true">{done ? <Icon name="check" /> : null}</span>
      <div>
        <strong>{title}</strong>
        {done ? <span className="visually-hidden"> (done)</span> : current ? <span className="visually-hidden"> (in progress)</span> : null}
        {children && <div className="muted">{children}</div>}
      </div>
    </li>
  );
}

/** order: row from public.orders; business: the location from the dashboard data; googleEnabled: GBP on. */
export function OrderProgress({ order, business, googleEnabled, googleLinked = false }) {
  const shipped = order.status === 'shipped';
  // A parcel only leaves once the listing is confirmed.
  const listingOk = shipped || !isPlaceholderReviewUrl(business.review_url);
  const trial = business.subscription?.status === 'trialing';
  const scanned = Boolean(business.last_scan_at);
  const pro = order.plan !== 'basic';
  const tracking = String(order.tracking || '').trim();
  const link = (tracking.match(/https?:\/\/\S+/) || [])[0] || null;
  const plates = `${order.quantity} plate${order.quantity > 1 ? 's' : ''}`;
  return (
    <section className="card order-card" aria-labelledby={`order-${order.id}`}>
      <div className="row spread">
        <h3 id={`order-${order.id}`} style={{ margin: 0 }}>Your order</h3>
        <span className="muted" style={{ fontSize: 13 }}>{plates} · {pro ? `Pro ${order.plan === 'year' ? 'yearly' : 'monthly'}` : 'Basic'}</span>
      </div>
      <ol className="osteps">
        <Step done title="Order paid">{order.paid_at ? formatDate(order.paid_at) : null}</Step>
        <Step done={listingOk} current={!listingOk} title={listingOk ? 'Google listing confirmed' : 'Confirming your Google listing'}>
          {listingOk ? 'Your plate opens your Google review page.' : 'We find and check your listing. We contact you if anything is unclear.'}
        </Step>
        <Step done={shipped} current={listingOk && !shipped} title={shipped ? `Shipped${order.shipped_at ? ` on ${formatDate(order.shipped_at)}` : ''}` : 'Preparing and testing your plate'}>
          {shipped
            ? (tracking ? <>Tracking: {link ? <a href={link} target="_blank" rel="noopener noreferrer">{tracking}</a> : tracking}</> : 'Delivery usually takes 2 to 3 working days.')
            : 'We configure the NFC and QR, test them, then ship (2 to 3 working days, free in Malaysia).'}
        </Step>
        <Step done={scanned} current={shipped && !scanned} title="Place it and tap it once">
          Put it where customers pay or wait, then tap it with your phone: your Google review page should open.{trial ? ' Your Pro billing starts with this first scan (at the latest 14 days after your order).' : ''}
        </Step>
        {business.is_pro && googleEnabled && (
          <Step done={googleLinked} title={googleLinked ? 'Google reviews connected' : 'Approve ReviewLah on Google'}>
            {googleLinked
              ? 'Your Google reviews now appear in your dashboard.'
              : <>You will receive an email from Google asking you to approve ReviewLah as a manager of your listing. Click Approve: we connect your reviews for you. <a href="/dashboard/google">Prefer to do it yourself?</a></>}
          </Step>
        )}
      </ol>
    </section>
  );
}
