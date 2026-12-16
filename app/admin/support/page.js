import { requireAdmin } from '../../../lib/admin';
import { formatDateTime } from '../../../lib/time';
import { Flash } from '../../ui/parts';
import { closeSupportRequest } from '../actions';
import { waLink } from '../../../lib/whatsapp';
import { Icon } from '../../ui/icons';

export const metadata = { title: 'Support' };

export default async function Support({ searchParams }) {
  const sp = await searchParams;
  const { supabase } = await requireAdmin();
  const showClosed = sp.show === 'closed';
  const { data, error } = await supabase.from('support_requests')
    .select('id,email,company_id,topic,message,status,created_at')
    .eq('status', showClosed ? 'closed' : 'open').order('created_at', { ascending: false }).limit(100);
  if (error) throw new Error(`support_requests: ${error.message}`);
  const companyIds = [...new Set((data || []).map((r) => r.company_id).filter(Boolean))];
  const { data: companies } = companyIds.length
    ? await supabase.from('companies').select('id,contact_name,phone,whatsapp').in('id', companyIds)
    : { data: [] };
  const companyOf = Object.fromEntries((companies || []).map((c) => [c.id, c]));
  const rows = data || [];

  return (
    <>
      <div className="page-head">
        <h1>Support</h1>
        <a className="btn out small" href={showClosed ? '/admin/support' : '/admin/support?show=closed'}>{showClosed ? 'Show open requests' : 'Show closed requests'}</a>
      </div>
      <Flash sp={sp} />
      <section className="card">
        {rows.length === 0 && <p className="muted">{showClosed ? 'No closed request.' : 'No open request. Messages sent from the dashboard help page appear here.'}</p>}
        {rows.map((r) => (
          <div className="review" key={r.id}>
            <div className="row spread">
              <div>
                <strong>{r.topic}</strong>
                <div className="muted break">
                  {r.email} · {formatDateTime(r.created_at)}
                  {r.company_id && <> · <a href={`/admin/customers/${r.company_id}`}>Open customer</a></>}
                </div>
              </div>
              <div className="row">
                {(() => {
                  const c = companyOf[r.company_id];
                  const wa = c && waLink(c.whatsapp || c.phone, `Hi ${String(c.contact_name || '').split(' ')[0] || 'there'}, this is Kevin from ReviewLah, about your message "${r.topic}": `);
                  return wa ? <a className="btn small wa-btn" href={wa} target="_blank" rel="noopener noreferrer"><Icon name="whatsapp" /> Reply on WhatsApp</a> : null;
                })()}
                {r.email && <a className="btn out small" href={`mailto:${r.email}?subject=${encodeURIComponent(`Re: ${r.topic} (ReviewLah)`)}`}>Reply by email</a>}
                <form action={closeSupportRequest}>
                  <input type="hidden" name="id" value={r.id} />
                  {showClosed && <input type="hidden" name="reopen" value="1" />}
                  <button className="btn small" type="submit">{showClosed ? 'Reopen' : 'Mark as done'}</button>
                </form>
              </div>
            </div>
            <div className="quote">{r.message}</div>
          </div>
        ))}
      </section>
    </>
  );
}
