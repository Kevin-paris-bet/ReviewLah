import { requireAdmin } from '../../lib/admin';
import { NavLinks, LogoutButton } from '../ui/client';
import { signOut } from '../dashboard/actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: { default: 'Admin', template: '%s — ReviewLah admin' } };

const ITEMS = [
  { href: '/admin', text: 'Overview', icon: 'home', exact: true },
  { href: '/admin/orders', text: 'Orders', icon: 'box' },
  { href: '/admin/customers', text: 'Customers', icon: 'user' },
  { href: '/admin/plates', text: 'Plates', icon: 'plate' },
  { href: '/admin/subscriptions', text: 'Plans', icon: 'card' },
  { href: '/admin/support', text: 'Support', icon: 'help' },
  { href: '/admin/google', text: 'Google', icon: 'star', desk: true },
  { href: '/admin/system', text: 'System', icon: 'settings', desk: true },
];

export default async function AdminLayout({ children }) {
  const { user } = await requireAdmin();
  return (
    <>
      <header className="top">
        <a className="logo" href="/admin">ReviewLah<span>.my</span><em>admin</em></a>
        <div className="top-right">
          <a className="btn quiet small" href="/dashboard">My dashboard</a>
          <span className="muted top-email">{user.email}</span>
          <LogoutButton action={signOut} />
        </div>
      </header>
      <div className="shell">
        <NavLinks items={ITEMS} footer={<a href="/admin/system">System and settings</a>} />
        <main className="main" id="main">{children}</main>
      </div>
    </>
  );
}
