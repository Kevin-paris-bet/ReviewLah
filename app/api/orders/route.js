import { NextResponse } from 'next/server';
import { adminClient } from '../../../lib/supabase/admin';
import { checkoutProvider } from '../../../lib/payments';
import { validateOrder } from '../../../lib/orders';
import { siteUrl } from '../../../lib/env';

export const dynamic = 'force-dynamic';

// Public order endpoint used by the site's checkout (/#checkout).
// Stores a pending order and returns the address of the provider's payment page. Nothing is
// created for the customer here: the location and the plates only exist once the provider has
// confirmed the payment (webhook -> lib/orders.js fulfillOrder).
export async function POST(request) {
  const origin = request.headers.get('origin');
  if (origin && origin !== siteUrl() && !origin.endsWith('.vercel.app') && !origin.startsWith('http://localhost')) {
    return NextResponse.json({ error: 'Not allowed.' }, { status: 403 });
  }
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 20000) return NextResponse.json({ error: 'Request too large.' }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
  const checked = validateOrder(body);
  if (!checked.ok) return NextResponse.json({ error: checked.error, field: checked.field }, { status: 400 });

  const provider = checkoutProvider();
  const admin = adminClient();
  if (!provider || !provider.createOrderCheckout || !admin) {
    return NextResponse.json({ error: 'Online payment is not open yet. Please contact us to order.' }, { status: 503 });
  }

  const { data: order, error } = await admin.from('orders').insert({ ...checked.order, provider: provider.name }).select('id').single();
  if (error || !order) {
    console.error('[orders] not stored', error?.message);
    return NextResponse.json({ error: 'We could not start your order. Please try again.' }, { status: 500 });
  }

  try {
    const checkout = await provider.createOrderCheckout({
      orderId: order.id,
      plan: checked.order.plan,
      quantity: checked.order.quantity,
      email: checked.order.email,
      businessName: checked.order.business_name,
      collectShipping: !checked.order.shipping,
      successUrl: `${siteUrl()}/#order-confirmed`,
      cancelUrl: `${siteUrl()}/#checkout`,
    });
    await admin.from('orders').update({ provider_checkout_id: checkout.checkoutId, updated_at: new Date().toISOString() }).eq('id', order.id);
    // The order id only lets the site report the paid order once to its analytics (public/js/track.js).
    return NextResponse.json({ url: checkout.url, orderId: order.id });
  } catch (e) {
    console.error('[orders] checkout not opened', e?.message);
    return NextResponse.json({ error: 'The payment page could not be opened. Please try again in a moment.' }, { status: 502 });
  }
}
