// Emails sent when a payment provider event changes a subscription: Pro switched on, a renewal
// payment failed, Pro ended. Best effort: the subscription state never depends on an email.
import { sendEmail } from './send';
import { brandEmail, textBlock, factsBlock, noteBlock, buttonBlock } from './layout';
import { siteUrl } from '../env';
import { formatDate } from '../time';
import { PRO_PRICES } from '../plans';
import { isValidEmail } from '../validation';
import { notifyAdmin } from '../telegram';

const PROMISE = 'Your plate and your Basic dashboard keep working in every case.';

export function billingMessage(kind, { businessName, interval, periodEnd, invoiceUrl }) {
  const plan = `${siteUrl()}/dashboard/billing`;
  if (kind === 'activated') {
    const price = PRO_PRICES[interval]?.label;
    const cancel = 'You can cancel the renewal at any time from your dashboard.';
    const button = { href: `${siteUrl()}/dashboard/analytics`, text: 'Open your analytics' };
    const facts = [...(price ? [['Plan', `Pro, ${price}`]] : []), ...(periodEnd ? [['Renews on', formatDate(periodEnd)]] : [])];
    return {
      subject: `Pro is on for ${businessName}`,
      ...brandEmail({
        eyebrow: 'ReviewLah Pro',
        heading: `Pro is on for ${businessName}`,
        paragraphs: [
          `Thank you. Your payment went through and Pro is active for ${businessName}${price ? ` (${price})` : ''}.`,
          periodEnd ? `It renews on ${formatDate(periodEnd)}. ${cancel}` : cancel,
          PROMISE,
        ],
        blocks: [
          textBlock(`Thank you. Your payment went through and Pro is active for ${businessName}.`),
          facts.length ? factsBlock(facts) : '',
          buttonBlock(button),
          textBlock(cancel),
          noteBlock({ text: PROMISE, tone: 'green' }),
        ],
        button,
      }),
    };
  }
  if (kind === 'payment_failed') {
    const intro = `The renewal payment for ${businessName} did not go through. It will be tried again automatically over the next days, and Pro stays on in the meantime.`;
    const action = invoiceUrl ? 'You can also pay the invoice now, or use another card, with the button below.' : 'You can check your plan and payments in your dashboard.';
    const ifNot = 'If the payment still fails, Pro switches off for this location.';
    const button = invoiceUrl ? { href: invoiceUrl, text: 'Pay the invoice' } : { href: plan, text: 'Open plan and payments' };
    return {
      subject: `Payment issue for ReviewLah Pro (${businessName})`,
      ...brandEmail({
        tone: 'navy',
        eyebrow: businessName,
        heading: 'We could not renew Pro',
        paragraphs: [intro, action, `${ifNot} ${PROMISE}`],
        blocks: [
          noteBlock({ text: intro, tone: 'amber' }),
          textBlock(action),
          buttonBlock(button),
          textBlock(ifNot),
          noteBlock({ text: PROMISE, tone: 'green' }),
        ],
        button,
      }),
    };
  }
  const kept = 'Your scan history is kept. You can switch Pro back on whenever you like.';
  const button = { href: plan, text: 'Open plan and payments' };
  return {
    subject: `Pro has ended for ${businessName}`,
    ...brandEmail({
      tone: 'navy',
      eyebrow: 'ReviewLah Pro',
      heading: `Pro has ended for ${businessName}`,
      paragraphs: [`Pro is now off for ${businessName}. ${PROMISE}`, kept],
      blocks: [
        textBlock(`Pro is now off for ${businessName}.`),
        noteBlock({ text: PROMISE, tone: 'green' }),
        textBlock(kept),
        buttonBlock(button),
      ],
      button,
    }),
  };
}

/** result: what billing_apply_event returned. Decides whether an email is due and sends it. */
export async function notifyBillingChange(admin, result) {
  if (!result || result.outcome !== 'applied' || result.kind !== 'subscription' || !result.business_id) return null;
  const before = result.previous_status || null;
  const now = result.status;
  let kind = null;
  if (now === 'active' && (before === null || before === 'incomplete')) kind = 'activated';
  else if (now === 'past_due' && before !== 'past_due') kind = 'payment_failed';
  else if (now === 'canceled' && before && before !== 'canceled' && before !== 'incomplete') kind = 'ended';
  if (!kind) return null;

  const { data: business } = await admin.from('businesses').select('name,company_id').eq('id', result.business_id).maybeSingle();
  if (!business) return null;
  const alert = {
    payment_failed: `⚠️ Pro payment failed for ${business.name}. Stripe retries; the customer got an email.`,
    ended: `🔚 Pro ended for ${business.name}.`,
    activated: `✅ Pro started for ${business.name}.`,
  }[kind];
  await notifyAdmin(`${alert}\nhttps://www.reviewlah.my/admin/customers/${business.company_id}`, { admin }).catch(() => {});
  const { data: company } = await admin.from('companies').select('owner_email').eq('id', business.company_id).maybeSingle();
  if (!isValidEmail(company?.owner_email)) return null;
  const { data: sub } = await admin.from('subscriptions').select('billing_interval,current_period_end').eq('id', result.subscription_id).maybeSingle();
  let invoiceUrl = null;
  if (kind === 'payment_failed') {
    const { data: payments } = await admin.from('payments').select('invoice_url,status,created_at').eq('business_id', result.business_id).neq('status', 'succeeded').order('created_at', { ascending: false }).limit(1);
    invoiceUrl = payments?.[0]?.invoice_url || null;
  }
  const message = billingMessage(kind, { businessName: business.name, interval: sub?.billing_interval, periodEnd: sub?.current_period_end, invoiceUrl });
  const sent = await sendEmail({ to: company.owner_email, ...message, idempotencyKey: `billing-${kind}-${result.subscription_id}-${String(sub?.current_period_end || '').slice(0, 10)}` });
  if (!sent.skipped) {
    await admin.from('email_log').insert({
      company_id: business.company_id, kind: `billing_${kind}`, period: '', to_email: company.owner_email,
      status: sent.ok ? 'sent' : 'failed', provider_id: sent.ok ? sent.id : null, error: sent.ok ? null : String(sent.error || '').slice(0, 300),
    });
  }
  return kind;
}
