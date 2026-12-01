// POST /api/order — заказ или сообщение с сайта: сохраняет в CRM (D1) и отправляет в Telegram.
// GET /api/order — диагностика. Env: TG_TOKEN, TG_CHAT_ID (Secrets), DB (D1 binding).
import { db, esc, cut, json, normPhone, nowIso, upsertCustomer, logOrder, tgApi, orderTelegram, tgMarkup, whenRu } from './db.js';

const sid = v => /^[a-z0-9-]{1,40}$/i.test(String(v || '')) ? String(v) : '';
const dateOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';

export async function onRequest({ request, env }) {
  const token = (env.TG_TOKEN || '').trim(), chat = (env.TG_CHAT_ID || '').trim();
  const url = new URL(request.url);
  const tg = (m, b) => tgApi(env, m, b);

  if (request.method === 'GET') {
    const out = { function: 'ok', host: 'cloudflare', TG_TOKEN: token ? 'set' : 'MISSING', TG_CHAT_ID: chat || 'MISSING', DB: env.DB ? 'connected' : 'MISSING', ADMIN_PASSWORD: env.ADMIN_PASSWORD ? 'set' : 'MISSING', IMAGES: env.IMAGES ? 'connected' : 'MISSING', AI: env.AI ? 'connected' : 'MISSING', POLLINATIONS_KEY: env.POLLINATIONS_KEY ? 'set' : 'MISSING', version: 'bg-4' };
    if (env.DB) { try { const D = await db(env); const r = await D.prepare('SELECT COUNT(*) n FROM orders').first(); out.orders_in_db = r.n; } catch (e) { out.DB = 'ERROR: ' + e.message; } }
    if (token) {
      const me = await tg('getMe', {}); out.bot = me.ok ? '@' + me.result.username : 'ERROR: ' + me.description;
      if (chat) { const c = await tg('getChat', { chat_id: chat }); out.group = c.ok ? (c.result.title || c.result.type) : 'ERROR: ' + c.description; }
    }
    return json(out);
  }
  if (request.method !== 'POST') return json({ ok: false }, 405);
  let D = null; try { D = await db(env); } catch (e) { D = null; }
  if ((!token || !chat) && !D) return json({ ok: false, error: 'not_configured' }, 503);

  let o; try { o = await request.json(); } catch (e) { o = null; }
  if (!o || typeof o !== 'object' || o.website) return json({ ok: false }, 400);
  const name = cut(o.name, 80).trim(), phoneRaw = cut(o.phone, 40).trim(), phone = normPhone(phoneRaw);
  if (!name || phoneRaw.replace(/\D/g, '').length < 6) return json({ ok: false, error: 'invalid' }, 400);

  // ---- сообщение со страницы «Контакты»
  if (o.type === 'message') {
    const text = cut(o.text, 1000).trim();
    if (!text) return json({ ok: false, error: 'invalid' }, 400);
    let saved = false;
    if (D) { try { await D.prepare('INSERT INTO messages (created_at, name, phone, text) VALUES (?, ?, ?, ?)').bind(nowIso(), name, phone, text).run(); await upsertCustomer(D, phone, name); saved = true; } catch (e) { } }
    let sent = false;
    if (token && chat) {
      const m = ['✉️ <b>Сообщение со страницы «Контакты»</b>', esc(whenRu()), '', `👤 ${esc(name)}`, `📞 ${esc(phone)}`, '', `💬 «${esc(text)}»`].join('\n');
      const r = await tg('sendMessage', { chat_id: chat, text: m, parse_mode: 'HTML', disable_web_page_preview: true }); sent = r.ok;
    }
    return sent || saved ? json({ ok: true }) : json({ ok: false, error: 'not_delivered' }, 502);
  }

  // ---- заказ из корзины
  const items = (Array.isArray(o.items) ? o.items.slice(0, 30) : []).map(it => ({
    id: sid(it.id), name: cut(it.name, 120), qty: Math.max(1, Math.min(99, parseInt(it.qty, 10) || 1)), sum: Math.max(0, Math.round(Number(it.sum) || 0)), color: cut(it.color, 60),
  }));
  if (!items.length) return json({ ok: false, error: 'invalid' }, 400);
  const msgr = { Instagram: 'Instagram', Telegram: 'Telegram', WhatsApp: 'WhatsApp', Viber: 'Viber', 'Звонок': 'позвонить' }[o.msgr] || cut(o.msgr, 20);
  const row = {
    num: cut(o.num, 12).replace(/\D/g, '') || String(Date.now()).slice(-5), source: 'site', status: 'new', name, phone, msgr,
    how: o.how === 'pickup' ? 'pickup' : 'delivery', town: cut(o.town, 60), addr: cut(o.addr, 200), pay: o.pay === 'card' ? 'card' : 'cash',
    sum: Math.max(0, Math.round(Number(o.sum) || 0)), event_date: dateOk(o.date), event_time: cut(o.time, 30), comment: cut(o.comm, 600).trim(), items: JSON.stringify(items),
  };

  let id = null;
  if (D) {
    try {
      const t = nowIso();
      const r = await D.prepare(`INSERT INTO orders (num, created_at, updated_at, source, status, name, phone, msgr, how, town, addr, pay, sum, event_date, event_time, comment, items)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(row.num, t, t, row.source, row.status, row.name, row.phone, row.msgr, row.how, row.town, row.addr, row.pay, row.sum, row.event_date, row.event_time, row.comment, row.items).run();
      id = r.meta.last_row_id;
      await upsertCustomer(D, phone, name);
      await logOrder(D, id, 'Сайт', 'Заказ оформлен на сайте');
    } catch (e) { id = null; }
  }

  let sent = false;
  if (token && chat) {
    const site = url.origin + '/';
    const lines = orderTelegram(row, site);
    const payload = ['n=' + row.num].concat(items.filter(it => it.id).map(it => [it.id, it.qty, it.color.replace(/[~|]/g, ' ')].join('~'))).join('|');
    if (payload.includes('~')) lines.push('', `🛒 <a href="${site}#order/${encodeURIComponent(payload)}">Открыть заказ с фото</a>`);
    const j = await tg('sendMessage', { chat_id: chat, text: lines.join('\n'), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: tgMarkup('new') });
    sent = j.ok;
    if (j.ok && D && id) {
      try { await D.prepare('UPDATE orders SET tg_chat = ?, tg_msg = ?, tg_text = ?, tg_entities = ? WHERE id = ?').bind(String(j.result.chat.id), j.result.message_id, j.result.text || '', JSON.stringify(j.result.entities || []), id).run(); } catch (e) { }
    }
  }
  return sent || id ? json({ ok: true, num: row.num }) : json({ ok: false, error: 'not_delivered' }, 502);
}
