// WhatsApp click-to-chat links (wa.me). Nothing is sent automatically: the link opens WhatsApp
// with the message ready, and the admin presses send.

/** Malaysian-friendly normalisation: "012-345 6789" → "60123456789". Null when not a phone number. */
export function waNumber(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = `60${digits.slice(1)}`;
  return digits.length >= 9 && digits.length <= 15 ? digits : null;
}

export function waLink(phone, message = '') {
  const number = waNumber(phone);
  if (!number) return null;
  return `https://wa.me/${number}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}

const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

/** Ready-made messages for an order, by its status. */
export function orderWhatsApp(order, { listingToConfirm = false } = {}) {
  const hello = `Hi ${first(order.contact_name)}, this is Kevin from ReviewLah.`;
  const plates = `${order.quantity} plate${order.quantity > 1 ? 's' : ''}`;
  if (order.status === 'pending') {
    return `${hello} I saw you started an order for ${order.business_name} (${plates}) but the payment was not completed. Can I help with anything, or answer a question?`;
  }
  if (order.status === 'shipped') {
    return `${hello} Your ${plates} for ${order.business_name} ${order.quantity > 1 ? 'are' : 'is'} on the way${order.tracking ? ` (tracking: ${order.tracking})` : ''}. Once ${order.quantity > 1 ? 'they arrive' : 'it arrives'}, place it where customers pay and tap it once with your phone. Any question, just reply here.`;
  }
  if (listingToConfirm) {
    return `${hello} Thank you for your order for ${order.business_name}! To set up your ${plates}, can you send me the link of your Google listing (Google Maps > your business > Share)? Then I program and ship ${order.quantity > 1 ? 'them' : 'it'}.`;
  }
  return `${hello} Thank you for your order for ${order.business_name}! I am preparing your ${plates} now and will send you the tracking as soon as ${order.quantity > 1 ? 'they ship' : 'it ships'}.`;
}
