// Prices and plan wording. The amounts match the public site (public/js/content.js).
export const CURRENCY = 'MYR';
export const PLATE_PRICE = 99;
// Plate price when it is ordered together with Pro (the site shows "Save RM80 per plate with Pro"). Pro is billed per plate: 3 plates, 3 Pro plans.
export const PRO_PLATE_PRICE = 19;
/** Pro ordered with a plate is free until the plate's first scan, and at the latest this many days. */
export const PRO_ORDER_TRIAL_DAYS = 14;
// Promo code applied by the site to every order (also in public/js/content.js): nothing to type.
export const PROMO = { code: 'WELCOMELAH', summary: 'free shipping in Malaysia and a 30-day money-back guarantee' };
export const MAX_PLATES_PER_ORDER = 20;

export const PRO_PRICES = {
  month: { amount: 39, label: 'RM39 / month', short: 'RM39/month', period: 'month' },
  year: { amount: 390, label: 'RM390 / year', short: 'RM390/year', period: 'year' },
};
export const YEARLY_SAVING = PRO_PRICES.month.amount * 12 - PRO_PRICES.year.amount;

export const BASIC_FEATURES = [
  'Your plate keeps working, with no subscription',
  'Total scan count for every plate',
  'Change your Google review link yourself',
];

export const PRO_FEATURES = [
  'Scans by day, week and month',
  'NFC taps compared with QR scans',
  'Busiest hours and days of the week',
  'Comparison between locations and plates',
  'A links page for your menu, WhatsApp, booking and socials',
  'CSV export and a monthly summary by email',
];

export function formatMoney(cents, currency = CURRENCY) {
  const amount = (Number(cents) || 0) / 100;
  const text = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return currency === 'MYR' ? `RM${text}` : `${text} ${currency}`;
}

export function isInterval(value) {
  return value === 'month' || value === 'year';
}
