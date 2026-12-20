// One-off helper: creates the "ReviewLah Pro" product and its two prices (RM39 / month and
// RM390 / year) in your Stripe account, then prints the two price ids to add in Vercel.
//
//   STRIPE_SECRET_KEY=sk_test_... node scripts/stripe-setup.mjs     (test mode)
//   STRIPE_SECRET_KEY=sk_live_... node scripts/stripe-setup.mjs     (production)
//
// The key is read from the environment of this command only: it is never written anywhere.
// You can also create them by hand in the Stripe Dashboard (Product catalogue > Add product).
const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error('Set STRIPE_SECRET_KEY for this command.');
  process.exit(1);
}

async function post(path, params) {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${data?.error?.message || JSON.stringify(data)}`);
  return data;
}

const product = await post('/v1/products', {
  name: 'ReviewLah Pro',
  description: 'Pro plan for one plate: Google review alerts, AI reply drafts, analytics, comparisons, links page, CSV export, monthly summary.',
  'metadata[app]': 'reviewlah',
});
const price = (amount, interval, lookup) => post('/v1/prices', {
  product: product.id, currency: 'myr', unit_amount: String(amount), 'recurring[interval]': interval,
  lookup_key: lookup, nickname: lookup, tax_behavior: 'inclusive',
});
const monthly = await price(3900, 'month', 'reviewlah_pro_monthly');
const yearly = await price(39000, 'year', 'reviewlah_pro_yearly');
console.log(`Mode: ${key.startsWith('sk_live_') ? 'live' : 'test'}`);
console.log(`STRIPE_PRICE_MONTHLY=${monthly.id}`);
console.log(`STRIPE_PRICE_YEARLY=${yearly.id}`);
