import { loadDashboard } from '../../lib/dashboard';
import { gbpEnabled } from '../../lib/env';
import { NavLinks, LogoutButton } from '../ui/client';
import { Icon } from '../ui/icons';
import { signOut } from './actions';
import { exitCustomerView } from '../admin/actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: { default: 'Dashboard', template: '%s — ReviewLah.my' } };

// Reviews waiting for a reply on the caller's own Pro locations (an admin sees only theirs too).
async function waitingReplies(data) {
  const ids = data.proBusinesses.map((b) => b.id);
  if (ids.length === 0) return 0;
  const { data: rows, error } = await data.supabase.from('google_reviews').select('id').in('business_id', ids).is('reply_comment', null).limit(100);
  return error ? 0 : (rows || []).length;
}

export default async function DashboardLayout({ children }) {
  const data = await loadDashboard();
  const google = gbpEnabled();
  const waiting = google ? await waitingReplies(data) : 0;
  const items = [
    { href: '/dashboard', text: 'Overview', icon: 'home', exact: true, also: ['/dashboard/locations'] },
    { href: '/dashboard/analytics', text: 'Analytics', icon: 'chart', also: ['/dashboard/compare'] },
    ...(google ? [{ href: '/dashboard/reviews', text: 'Reviews', icon: 'star', also: ['/dashboard/google'], badge: waiting > 99 ? '99+' : waiting || null }] : []),
    { href: '/dashboard/links', text: 'Links', icon: 'link', desk: google },
    { href: '/dashboard/billing', text: 'Plan', icon: 'card' },
    { href: '/dashboard/account', text: 'Account', icon: 'user' },
    { href: '/dashboard/help', text: 'Help', icon: 'help', desk: true },
  ];
  return (
    <>
      <header className="top">
        <a className="logo" href="/dashboard">ReviewLah<span>.my</span></a>
        <div className="top-right">
          {data.isAdmin && !data.viewing && <a className="btn quiet small" href="/admin">Admin</a>}
          <span className="muted top-email">{data.user.email}</span>
          <a className="btn quiet small top-help" href="/dashboard/help" aria-label="Help and contact"><Icon name="help" /></a>
          {data.viewing
            ? <form action={exitCustomerView}><button className="btn small" type="submit">Exit customer view</button></form>
            : <LogoutButton action={signOut} />}
        </div>
      </header>
      <div className="shell">
        <NavLinks items={items} footer={<>Need a hand? <a href="/dashboard/help">Help and contact</a></>} />
        <main className="main" id="main">
          {data.viewing && (
            <div className="warn view-banner" role="status">
              <strong>Customer view: {data.viewing.name || 'customer'}.</strong> You see their dashboard as they do. Read-only: saving, connecting and replying are turned off.
            </div>
          )}
          {children}
        </main>
      </div>
    </>
  );
}
