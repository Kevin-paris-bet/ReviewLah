import { requireAdmin } from '../../../lib/admin';
import { formatDateTime } from '../../../lib/time';
import { formatMoney } from '../../../lib/plans';
import { goUrl } from '../../../lib/env';
import { Flash } from '../../ui/parts';
import { setOrderShipped } from '../actions';
import { COURIERS } from '../../../lib/orders';

export const metadata = { title: 'Orders' };

const VIEWS = {
  paid: { status: ['paid'], title: 'To program and ship', empty: 'Nothing to ship. Paid orders from the website appear here.' },
  shipped: { status: ['shipped'], title: 'Shipped', empty: 'No order shipped yet.' },
  pending: { status: ['pending'], title: 'Started, not paid', empty: 'No unpaid order. Orders whose payment was not completed are removed after 7 days.' },
};

function planText(plan) {
  return plan === 'month' ? 'Pro monthly' : plan === 'year' ? 'Pro yearly' : 'Basic';
}

function address(shipping) {
  const a = shipping?.address || {};
  return [shipping?.name, a.line1, a.line2, [a.postal_code, a.city].filter(Boolean).join(' '), a.state].filter(Boolean);
}

export default async function Orders({ searchParams }) {
  const sp = await searchParams;
  const { supabase } = await requireAdmin();
  const key = VIEWS[sp.show] ? sp.show : 'paid';
  const view = VIEWS[key];
  const { data, error } = await supabase.from('orders')
    .select('id,status,plan,quantity,email,contact_name,phone,business_name,business_address,review_link,review_url,other_locations,amount_cents,currency,shipping,company_id,business_id,plate_codes,tracking,provider_payment_id,paid_at,shipped_at,created_at')
    .in('status', view.status).order(key === 'paid' ? 'paid_at' : 'created_at', { ascending: key === 'paid' }).limit(100);
  if (error) throw new Error(`orders: ${error.message}`);
  const rows = data || [];
  const paymentIds = rows.map((r) => r.provider_payment_id).filter(Boolean);
  const { data: payments } = paymentIds.length
    ? await supabase.from('payments').select('provider_payment_id,status,invoice_url').in('provider_payment_id', paymentIds)
    : { data: [] };
  const paymentOf = Object.fromEntries((payments || []).map((p) => [p.provider_payment_id, p]));

  return (
    <>
      <div className="page-head">
        <h1>Orders</h1>
        <div className="row">
          {Object.entries(VIEWS).map(([k, v]) => (
            <a key={k} className={`btn small ${k === key ? '' : 'out'}`} href={k === 'paid' ? '/admin/orders' : `/admin/orders?show=${k}`}>{v.title}</a>
          ))}
        </div>
      </div>
      <Flash sp={sp} />
      <section className="card">
        <h2>{view.title}</h2>
        {rows.length === 0 && <p className="muted">{view.empty}</p>}
        {rows.map((o) => {
          const payment = paymentOf[o.provider_payment_id];
          return (
            <div className="review" key={o.id}>
              <div className="row spread">
                <div>
                  <strong>{o.business_name}</strong> {` · ${o.quantity} plate${o.quantity > 1 ? 's' : ''} · ${planText(o.plan)}`}
                  {o.amount_cents != null && <> · {formatMoney(o.amount_cents, o.currency)}</>}
                  {payment?.status === 'refunded' && <span className="badge"> REFUNDED</span>}
                  <div className="muted break">
                    {[o.contact_name, o.email, o.phone].filter(Boolean).join(' · ')} · {formatDateTime(o.paid_at || o.created_at)}
                    {o.company_id && <> · <a href={`/admin/customers/${o.company_id}`}>Open customer</a></>}
                    {payment?.invoice_url && <> · <a href={payment.invoice_url} target="_blank" rel="noreferrer">Invoice</a></>}
                  </div>
                </div>
                {o.status !== 'pending' && (
                  <form action={setOrderShipped} className="row">
                    <input type="hidden" name="order_id" value={o.id} />
                    <input type="hidden" name="shipped" value={o.status === 'paid' ? 'true' : 'false'} />
                    {o.status === 'paid' && (
                      <>
                        <select name="courier" aria-label="Courier" defaultValue="">
                          <option value="">Courier</option>
                          {COURIERS.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <input name="tracking" placeholder="Tracking number or link" maxLength={160} aria-label="Tracking number or link" />
                      </>
                    )}
                    <button className={`btn small ${o.status === 'paid' ? '' : 'out'}`} type="submit">{o.status === 'paid' ? 'Mark as shipped and email the customer' : 'Back to “to ship”'}</button>
                  </form>
                )}
              </div>
              <dl className="kv">
                {o.status !== 'pending' && <><dt>Ship to</dt><dd className="break">{address(o.shipping).join(', ') || '—'}</dd></>}
                <dt>Business address</dt><dd className="break">{o.business_address || '—'}</dd>
                <dt>Google link</dt>
                <dd className="break">
                  {o.review_link
                    ? <a href={o.review_link} target="_blank" rel="noreferrer">{o.review_link}</a>
                    : <>Not given: plates open a Google Maps search for now. Find the listing, then change the review link of the location (Open customer) before programming.</>}
                </dd>
                {o.other_locations && <><dt>Other locations</dt><dd className="quote">{o.other_locations}</dd></>}
                {o.tracking && <><dt>Tracking</dt><dd>{o.tracking}{o.shipped_at ? ` · shipped ${formatDateTime(o.shipped_at)}` : ''}</dd></>}
                {(o.plate_codes || []).map((code) => (
                  <span key={code} style={{ display: 'contents' }}>
                    <dt>Plate {code}</dt>
                    <dd><code>{goUrl(code, 'nfc')}</code> (NFC) · <code>{goUrl(code, 'qr')}</code> (QR)</dd>
                  </span>
                ))}
              </dl>
            </div>
          );
        })}
      </section>
    </>
  );
}
