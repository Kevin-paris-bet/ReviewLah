// Admin alerts on Telegram. TELEGRAM_BOT_TOKEN (Vercel) is the bot; the chat that receives the
// alerts is chosen once in /admin/system and kept in app_settings (key 'telegram_chat').
// Every call is best effort: an alert that cannot be sent never blocks a payment, an order or a page.
import { adminClient } from './supabase/admin';

const API = 'https://api.telegram.org';
const SETTING = 'telegram_chat';

export function telegramToken() {
  return String(process.env.TELEGRAM_BOT_TOKEN || '').trim();
}

async function call(method, body, { fetchImpl = fetch } = {}) {
  const token = telegramToken();
  if (!token) return { ok: false, skipped: true };
  try {
    const response = await fetchImpl(`${process.env.TELEGRAM_API_URL || API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
    });
    const json = await response.json().catch(() => ({}));
    return json && json.ok ? { ok: true, result: json.result } : { ok: false, error: json?.description || `Telegram answered ${response.status}` };
  } catch (error) {
    return { ok: false, error: error?.message || 'network error' };
  }
}

export async function telegramChat(admin = adminClient()) {
  if (!admin) return null;
  const { data } = await admin.from('app_settings').select('value').eq('key', SETTING).maybeSingle();
  return data?.value?.id ? data.value : null;
}

export async function saveTelegramChat(admin, chat) {
  return admin.from('app_settings').upsert({ key: SETTING, value: chat, updated_at: new Date().toISOString() });
}

/** Chats that wrote to the bot recently: [{ id, name }]. Used once, to pick Kevin's chat. */
export async function recentTelegramChats(options) {
  const r = await call('getUpdates', { limit: 50, allowed_updates: ['message'] }, options);
  if (!r.ok) return r;
  const chats = new Map();
  for (const u of r.result || []) {
    const chat = u.message?.chat;
    if (!chat || chat.type !== 'private') continue;
    chats.set(chat.id, { id: chat.id, name: [chat.first_name, chat.last_name].filter(Boolean).join(' ') + (chat.username ? ` (@${chat.username})` : '') });
  }
  return { ok: true, chats: [...chats.values()] };
}

export async function sendTelegram(chatId, text, options) {
  return call('sendMessage', { chat_id: chatId, text: String(text).slice(0, 4000), disable_web_page_preview: true }, options);
}

/** Sends one alert to the admin chat, if Telegram is set up. Never throws. */
export async function notifyAdmin(text, { admin = adminClient(), ...options } = {}) {
  try {
    if (!telegramToken()) return { ok: false, skipped: true };
    const chat = await telegramChat(admin);
    if (!chat) return { ok: false, skipped: true };
    return await sendTelegram(chat.id, text, options);
  } catch (error) {
    return { ok: false, error: error?.message || 'failed' };
  }
}
