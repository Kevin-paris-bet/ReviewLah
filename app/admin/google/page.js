import { requireAdmin } from '../../../lib/admin';
import { adminClient } from '../../../lib/supabase/admin';
import { gbpEnabled } from '../../../lib/env';
import { agencyConnections, agencyListings } from '../../../lib/google/agency';
import { timeAgo } from '../../../lib/time';
import { Flash } from '../../ui/parts';
import { Submit } from '../../ui/client';
import { adminLinkListing, adminUnlinkListing } from '../actions';

export const metadata = { title: 'Google listings' };

export default async function GoogleListings({ searchParams }) {
  const sp = await searchParams;
  await requireAdmin();
  const admin = adminClient();
  if (!gbpEnabled() || !admin) {
    return (
      <>
        <div className="page-head"><h1>Google listings</h1></div>
        <section className="card"><p className="muted">The Google connection is not set up (GBP_ENABLED or the Supabase secret key is missing).</p></section>
      </>
    );
  }

  const connections = await agencyConnections(admin);
  const { listings, errors } = await agencyListings(admin, connections);
  const { data: businesses } = await admin.from('businesses').select('id,name,company_id,created_at').order('created_at', { ascending: false }).limit(300);
  const companyIds = [...new Set((businesses || []).map((b) => b.company_id))];
  const { data: companies } = companyIds.length ? await admin.from('companies').select('id,name').in('id', companyIds) : { data: [] };
  const companyName = Object.fromEntries((companies || []).map((c) => [c.id, c.name]));
  const { data: links } = await admin.from('google_locations').select('business_id,connection_id,account_name,location_name,title,address,last_synced_at,sync_error');
  const linkOf = Object.fromEntries((links || []).map((l) => [l.business_id, l]));
  const agencyIds = new Set(connections.map((c) => c.id));
  const pro = [];
  for (const b of businesses || []) {
    const { data } = await admin.rpc('business_is_pro', { p_business_id: b.id });
    if (data === true) pro.push(b);
  }
  pro.sort((a, b) => Number(Boolean(linkOf[a.id])) - Number(Boolean(linkOf[b.id])));
  const taken = new Set((links || []).map((l) => `${l.account_name}|${l.location_name}`));
  const free = listings.filter((l) => !taken.has(`${l.accountName}|${l.locationName}`));
  const active = connections.filter((c) => c.status === 'active');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Google listings</h1>
          <p className="muted">Link each Pro location to its Google listing with ReviewLah’s Google account. The customer only approves ReviewLah as a manager of the listing on Google.</p>
        </div>
      </div>
      <Flash sp={sp} />

      <section className="card">
        <h2>ReviewLah’s Google account</h2>
        {active.length ? (
          <p>Connected: <strong>{active.map((c) => c.account_label || c.company?.owner_email || 'Google account').join(', ')}</strong> · {listings.length} {listings.length === 1 ? 'listing' : 'listings'} managed{free.length !== listings.length ? `, ${free.length} not linked yet` : ''}.</p>
        ) : (
          <div className="warn">
            Not connected yet. Log in to <strong>your own</strong> dashboard (the account of contact.reviewlah@gmail.com), open Reviews, then Google connection, and press “Connect Google” with contact.reviewlah@gmail.com. Come back here afterwards.
          </div>
        )}
        {errors.length > 0 && <div className="warn">Google did not answer for: {errors.join(', ')}. Try again in a minute, or connect Google again from your own dashboard.</div>}
        <details className="faq">
          <summary>How to get access to a customer’s listing</summary>
          <p>1. Open Google Maps or business.google.com with contact.reviewlah@gmail.com and search the customer’s business. 2. Choose “Request access” (or ask the customer to add contact.reviewlah@gmail.com as a Manager in their Business Profile, People and access). 3. The customer receives an email from Google and clicks Approve. 4. Refresh this page: the listing appears in the list below, then link it.</p>
        </details>
      </section>

      <section className="card">
        <h2>Pro locations</h2>
        {pro.length === 0 && <p className="muted">No Pro location yet.</p>}
        {pro.map((b) => {
          const link = linkOf[b.id];
          const managed = link && agencyIds.has(link.connection_id);
          return (
            <div className="review" key={b.id}>
              <div className="row spread">
                <div>
                  <strong>{b.name}</strong> <span className="muted">· <a href={`/admin/customers/${b.company_id}`}>{companyName[b.company_id] || 'Customer'}</a></span>
                  <div className="muted break" style={{ fontSize: 14 }}>
                    {link
                      ? <>Linked to <strong>{link.title}</strong>{link.address ? `, ${link.address}` : ''} · {managed ? 'managed by ReviewLah' : 'connected by the customer'}{link.last_synced_at ? ` · synced ${timeAgo(link.last_synced_at)}` : ''}</>
                      : 'Not linked: no reviews in the dashboard yet.'}
                  </div>
                  {link?.sync_error && <div className="warn" style={{ marginTop: 6 }}>{link.sync_error}</div>}
                </div>
                {link && managed && (
                  <form action={adminUnlinkListing}>
                    <input type="hidden" name="business_id" value={b.id} />
                    <Submit className="btn out small" pending="Unlinking…">Unlink</Submit>
                  </form>
                )}
              </div>
              {!link && active.length > 0 && (
                free.length ? (
                  <form action={adminLinkListing} className="row" style={{ marginTop: 8 }}>
                    <input type="hidden" name="business_id" value={b.id} />
                    <select name="listing" required aria-label={`Google listing for ${b.name}`} defaultValue="" style={{ minWidth: 240, flex: 1 }}>
                      <option value="" disabled>Choose the Google listing</option>
                      {free.map((l) => (
                        <option key={`${l.connectionId}|${l.accountName}|${l.locationName}`} value={`${l.connectionId}|${l.accountName}|${l.locationName}`}>
                          {l.title}{l.address ? ` — ${l.address}` : ''}
                        </option>
                      ))}
                    </select>
                    <Submit className="btn small" pending="Linking…">Link and import reviews</Submit>
                  </form>
                ) : <p className="muted" style={{ fontSize: 14, marginTop: 6 }}>No free listing: ask the customer to approve ReviewLah as a manager on Google, then refresh.</p>
              )}
            </div>
          );
        })}
      </section>
    </>
  );
}
