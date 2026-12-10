import { loadDashboard } from '../../lib/dashboard';
import { gbpEnabled } from '../../lib/env';
import { NavLinks } from '../ui/client';
import { signOut } from './actions';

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
          {data.isAdmin && <a className="btn quiet small" href="/admin">Admin</a>}
          <span className="muted top-email">{data.user.email}</span>
          <form action={signOut}><button className="btn out small" type="submit">Log out</button></form>
        </div>
      </header>
      <div className="shell">
        <NavLinks items={items} footer={<>Need a hand? <a href="/dashboard/help">Help and contact</a></>} />
        <main className="main" id="main">{children}</main>
      </div>
    </>
  );
}
