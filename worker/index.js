// Cloudflare Worker entry: /api/* → обработчики, всё остальное — статика. Cron — утренняя сводка в Telegram.
import { onRequest as order } from '../functions/api/order.js';
import { onRequest as tg } from '../functions/api/tg.js';
import { onRequest as admin } from '../functions/api/admin.js';
import { catalog, image } from '../functions/api/catalog.js';
import { ev } from '../functions/api/ev.js';
import { db, tgApi, localDate, esc, lei, STATUS } from '../functions/api/db.js';

async function morning(env) {
  if (!env.TG_TOKEN || !env.TG_CHAT_ID) return;
  const D = await db(env); if (!D) return;
  const today = localDate();
  const rows = (await D.prepare("SELECT id, num, status, name, phone, how, town, addr, sum, event_time, items FROM orders WHERE event_date = ? AND status IN ('new','accepted') ORDER BY CASE WHEN event_time = '' OR event_time = 'Любое время' THEN 'zz' ELSE event_time END, id").bind(today).all()).results || [];
  const fresh = await D.prepare("SELECT COUNT(*) n FROM orders WHERE status = 'new'").first();
  const msgs = await D.prepare('SELECT COUNT(*) n FROM messages WHERE done = 0').first();
  const d = new Date().toLocaleDateString('ru-RU', { timeZone: 'Europe/Chisinau', weekday: 'long', day: 'numeric', month: 'long' });
  const L = [`☀️ <b>Доброе утро! Заказы на сегодня</b>`, esc(d), ''];
  if (!rows.length) L.push('На сегодня заказов нет.');
  rows.forEach((o, i) => {
    let it = []; try { it = JSON.parse(o.items || '[]'); } catch (e) { }
    L.push(`${i + 1}. <b>${esc(o.event_time && o.event_time !== 'Любое время' ? o.event_time : 'любое время')}</b> — №${esc(o.num)}, ${esc(o.name)}, ${esc(o.phone)}`,
      `   ${esc(it.map(x => x.name + (x.qty > 1 ? ' ×' + x.qty : '')).join('; '))}`,
      `   ${o.how === 'pickup' ? '🏠 самовывоз' : '🚚 ' + esc([o.town, o.addr].filter(Boolean).join(', '))} · ${lei(o.sum)}${o.status === 'new' ? ' · ⚠️ ещё не принят' : ''}`);
  });
  if (fresh.n) L.push('', `🆕 Непринятых заказов всего: ${fresh.n}`);
  if (msgs.n) L.push(`✉️ Необработанных сообщений: ${msgs.n}`);
  await tgApi(env, 'sendMessage', { chat_id: env.TG_CHAT_ID, text: L.join('\n'), parse_mode: 'HTML', disable_web_page_preview: true });
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/order') return order({ request, env, ctx });
    if (pathname === '/api/tg') return tg({ request, env, ctx });
    if (pathname === '/api/ev') return ev({ request, env, ctx });
    if (pathname === '/api/catalog') return catalog({ request, env, ctx });
    if (pathname.startsWith('/api/img/')) return image({ request, env, ctx });
    if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return admin({ request, env, ctx });
    return env.ASSETS.fetch(request);
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(morning(env)); },
};
export { morning };
