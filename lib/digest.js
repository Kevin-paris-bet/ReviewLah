// The morning summary sent to the admin on Telegram by the daily job.
import { loadMoney } from './admin-money';
import { formatMoney } from './plans';
import { isPlaceholderReviewUrl } from './orders';

export async function dailyDigest(admin, now = new Date()) {
  const dayAgo = new Date(now.getTime() - 86400000).toISOString();
  const [money, toShip, support, started, newCustomers] = await Promise.all([
    loadMoney(admin, now),
    admin.from('orders').select('id,business_id,review_url').eq('status', 'paid'),
    admin.from('support_requests').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    admin.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'pending').gte('created_at', dayAgo),
    admin.from('companies').select('id', { count: 'exact', head: true }).gte('created_at', dayAgo),
  ]);
  const ship = toShip.data || [];
  const toConfirm = ship.filter((o) => isPlaceholderReviewUrl(o.review_url)).length;
  const lines = [
    '☀️ ReviewLah this morning',
    `• Orders to ship: ${ship.length}${toConfirm ? ` (${toConfirm} Google listing${toConfirm > 1 ? 's' : ''} to confirm)` : ''}`,
    `• Open support requests: ${support.count || 0}`,
    `• New customers (24 h): ${newCustomers.count || 0} · checkouts started, not paid: ${started.count || 0}`,
    `• Received this month: ${formatMoney(money.receivedCents)} · Pro per month: ${formatMoney(money.recurringCents)} (${money.paying} paying${money.trialing ? `, ${money.trialing} in trial` : ''})`,
    'https://www.reviewlah.my/admin',
  ];
  return lines.join('\n');
}
