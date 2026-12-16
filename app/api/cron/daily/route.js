import { NextResponse } from 'next/server';
import { adminClient } from '../../../../lib/supabase/admin';
import { cronAuthorized } from '../../../../lib/cron';
import { klParts, previousMonthKey } from '../../../../lib/time';
import { gbpEnabled } from '../../../../lib/env';
import { sendMonthlySummaries } from '../../../../lib/email/summaries';
import { syncAllConnections } from '../../../../lib/google/sync';
import { endTrialsOnFirstScan } from '../../../../lib/billing-trials';
import { sendFirstWeekEmails } from '../../../../lib/email/first-week';
import { dailyDigest } from '../../../../lib/digest';
import { notifyAdmin } from '../../../../lib/telegram';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// One scheduled job, every day at 09:00 Malaysia time (vercel.json). It:
//  1. closes subscriptions whose period is over and erases old device fingerprints, and starts Pro
//     billing for plates ordered with Pro once they have been scanned;
//  2. sends the monthly summary during the first days of the month (each customer once);
//  3. when GBP_ENABLED: refreshes Google reviews (safety net behind the Pub/Sub alerts) and
//     deletes Google data of locations that have not been Pro for 30 days.
// Every step is idempotent, so a retry or a manual run is harmless.
export async function GET(request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const admin = adminClient();
  if (!admin) return NextResponse.json({ error: 'SUPABASE_SECRET_KEY is not configured' }, { status: 503 });

  const started = Date.now();
  const out = {};

  const maintenance = await admin.rpc('maintenance_daily');
  out.maintenance = maintenance.error ? { error: maintenance.error.message } : maintenance.data;
  const orders = await admin.rpc('orders_cleanup');
  out.unpaid_orders_removed = orders.error ? { error: orders.error.message } : orders.data;

  // Pro ordered with a plate: billing starts once the plate has been scanned (it is in place).
  out.trials = await endTrialsOnFirstScan(admin, { deadline: started + 15000 }).catch((error) => ({ error: error?.message || 'failed' }));

  if (klParts().day <= 5) {
    out.monthly_summary = await sendMonthlySummaries(admin, { month: previousMonthKey(), deadline: started + 30000 });
  }

  out.first_week = await sendFirstWeekEmails(admin, { deadline: started + 38000 }).catch((error) => ({ error: error?.message || 'failed' }));

  if (gbpEnabled()) {
    out.google = await syncAllConnections(admin, { deadline: started + 50000 }).catch((error) => ({ error: error?.message || 'sync failed' }));
  }

  // Morning summary on Telegram (the job runs at 9:00 in Kuala Lumpur), with any problem above.
  const problems = Object.entries(out).filter(([, v]) => v && typeof v === 'object' && v.error).map(([k, v]) => `${k}: ${v.error}`);
  const digest = await dailyDigest(admin).catch(() => null);
  if (digest || problems.length) {
    out.telegram = await notifyAdmin([digest, problems.length ? `🚨 Daily job problems:\n${problems.join('\n')}` : ''].filter(Boolean).join('\n\n'), { admin });
  }

  return NextResponse.json({ ok: true, ms: Date.now() - started, ...out });
}
