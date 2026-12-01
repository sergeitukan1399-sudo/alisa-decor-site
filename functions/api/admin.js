// /api/admin/* — API админки (CRM). Вход по паролю из секрета ADMIN_PASSWORD, сессия в подписанной cookie.
import { db, json, cut, normPhone, nowIso, upsertCustomer, logOrder, syncTelegram, tgApi, orderTelegram, tgMarkup, localDate, STATUS, SOURCES, CATS, seedCatalog, productOut } from './db.js';

const COOKIE = 'alisa_crm';
const DAYS = 30;
const enc = new TextEncoder();
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode('alisa-crm:' + key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const s = await crypto.subtle.sign('HMAC', k, enc.encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(s))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' }[c]));
}
function eq(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function session(request, env) {
  const pw = env.ADMIN_PASSWORD; if (!pw) return null;
  const m = (request.headers.get('Cookie') || '').match(new RegExp(COOKIE + '=([^;]+)'));
  if (!m) return null;
  const [exp, who, sig] = decodeURIComponent(m[1]).split('.');
  if (!exp || !sig || Date.now() > +exp) return null;
  return eq(sig, await hmac(pw, exp + '.' + who)) ? { who: decodeURIComponent(atob(who || '')) || 'Админ' } : null;
}
const FLUX_PROMPT = 'Change only the background of this photo. Keep the balloon arrangement from this photo exactly as it is: the same balloons, the same number of balloons, the same colors, shapes, sizes and positions, the same ribbons, bows, weights, boxes and foil figures, and the same text, letters and numbers on the balloons. Do not replace, redraw or restyle the arrangement and do not add any new balloons or objects. Remove the room, walls, doors, floor, furniture and all other objects behind the arrangement. New background: a seamless matte light gray studio backdrop, color #C9C9CC, even and clean, with no visible horizon line. Soft diffused studio light, a very soft subtle shadow of the arrangement on the backdrop and small soft contact shadows under the weights. The whole arrangement stays fully visible in the center of the frame with empty gray space around it. Photorealistic product photo.';
const POLL_PROMPT = 'Edit this photo: change only the background. Keep the balloon arrangement exactly the same as in the photo: same balloons and their number, colors, shapes, sizes and positions, same ribbons, bows, weights, boxes and foil figures, same text, letters and numbers. Do not redraw, restyle or replace the arrangement and add nothing new. Remove the room, walls, doors, floor, furniture and all objects behind it. New background: seamless matte light gray studio backdrop, color #C9C9CC, even, no horizon line. Soft diffused studio light, very soft subtle shadow of the arrangement on the backdrop, small soft contact shadows under the weights. Arrangement centered, fully visible, nothing cropped, empty gray space around it. Photorealistic product photo.';
const dateOk = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
const int = v => (v === '' || v == null) ? null : Math.max(0, Math.round(Number(v) || 0));

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/admin\/?/, '').replace(/\/$/, '');
  const method = request.method;
  if (!env.ADMIN_PASSWORD) return json({ ok: false, error: 'admin_not_configured' }, 503);
  const body = async () => { try { return await request.json(); } catch (e) { return {}; } };
  // CSRF: write requests must come from our own origin
  if (method !== 'GET') { const or = request.headers.get('Origin'); if (or && or !== url.origin) return json({ ok: false }, 403); }

  if (path === 'login' && method === 'POST') {
    const b = await body();
    if (!eq(String(b.password || ''), env.ADMIN_PASSWORD)) { await new Promise(r => setTimeout(r, 800)); return json({ ok: false, error: 'wrong_password' }, 401); }
    const who = cut(String(b.who || '').trim(), 40) || 'Админ';
    const exp = String(Date.now() + DAYS * 864e5), w = btoa(encodeURIComponent(who));
    const v = encodeURIComponent(`${exp}.${w}.${await hmac(env.ADMIN_PASSWORD, exp + '.' + w)}`);
    return json({ ok: true, who }, 200, { 'Set-Cookie': `${COOKIE}=${v}; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAYS * 86400}` });
  }
  if (path === 'logout') return json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; Path=/api/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });

  const me = await session(request, env);
  if (!me) return json({ ok: false, error: 'auth' }, 401);
  if (path === 'me') return json({ ok: true, who: me.who, db: !!env.DB, telegram: !!(env.TG_TOKEN && env.TG_CHAT_ID) });

  let D; try { D = await db(env); } catch (e) { return json({ ok: false, error: 'db: ' + e.message }, 500); }
  if (!D) return json({ ok: false, error: 'db_missing' }, 503);
  const all = async (q, ...a) => (await D.prepare(q).bind(...a).all()).results || [];

  // ---- сводка
  if (path === 'stats') {
    const today = localDate(), tomorrow = localDate(new Date(), 1), month = today.slice(0, 7);
    const c = await all('SELECT status, COUNT(*) n FROM orders GROUP BY status');
    const by = Object.fromEntries(c.map(r => [r.status, r.n]));
    const t = await D.prepare("SELECT COUNT(*) n FROM orders WHERE event_date = ? AND status IN ('new','accepted')").bind(today).first();
    const tm = await D.prepare("SELECT COUNT(*) n FROM orders WHERE event_date = ? AND status IN ('new','accepted')").bind(tomorrow).first();
    const rev = await D.prepare("SELECT COALESCE(SUM(sum + COALESCE(delivery_fee,0)),0) s, COUNT(*) n FROM orders WHERE status = 'done' AND substr(COALESCE(NULLIF(event_date,''), substr(created_at,1,10)),1,7) = ?").bind(month).first();
    const msg = await D.prepare('SELECT COUNT(*) n FROM messages WHERE done = 0').first();
    return json({ ok: true, by, today: t.n, tomorrow: tm.n, month_revenue: rev.s, month_done: rev.n, messages: msg.n, today_date: today });
  }

  // ---- заказы
  if (path === 'orders' && method === 'GET') {
    const st = url.searchParams.get('status') || '', q = (url.searchParams.get('q') || '').trim(), from = dateOk(url.searchParams.get('from')), to = dateOk(url.searchParams.get('to'));
    const w = [], a = [];
    if (st && st !== 'all') { if (st === 'active') w.push("status IN ('new','accepted')"); else { w.push('status = ?'); a.push(st); } }
    if (from) { w.push('event_date >= ?'); a.push(from); }
    if (to) { w.push('event_date <= ?'); a.push(to); }
    if (q) { w.push('(name LIKE ? OR phone LIKE ? OR num LIKE ? OR items LIKE ? OR addr LIKE ?)'); const l = '%' + q + '%'; a.push(l, '%' + q.replace(/\D/g, '') + '%', l, l, l); }
    const order = from || to ? "ORDER BY event_date, CASE WHEN event_time = '' OR event_time = 'Любое время' THEN 'zz' ELSE event_time END, id" : 'ORDER BY id DESC';
    const rows = await all(`SELECT id, num, created_at, source, status, name, phone, how, town, addr, sum, delivery_fee, event_date, event_time, items, note FROM orders ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ${order} LIMIT 300`, ...a);
    return json({ ok: true, orders: rows });
  }
  if (path === 'orders' && method === 'POST') {
    const b = await body();
    const name = cut(b.name, 80).trim(), phone = normPhone(b.phone);
    if (!name || !phone) return json({ ok: false, error: 'Укажите имя и телефон' }, 400);
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 30).map(it => ({ id: cut(it.id, 40), name: cut(it.name, 120).trim(), qty: Math.max(1, Math.min(99, parseInt(it.qty, 10) || 1)), sum: int(it.sum) || 0, color: cut(it.color, 60) })).filter(it => it.name);
    if (!items.length) return json({ ok: false, error: 'Добавьте хотя бы одну позицию' }, 400);
    const row = {
      num: String(Date.now()).slice(-5), source: SOURCES[b.source] ? b.source : 'other', status: STATUS[b.status] ? b.status : 'accepted', name, phone, msgr: cut(b.msgr, 20),
      how: b.how === 'pickup' ? 'pickup' : 'delivery', town: cut(b.town, 60), addr: cut(b.addr, 200), pay: b.pay === 'card' ? 'card' : 'cash',
      sum: int(b.sum) ?? items.reduce((s, it) => s + it.sum, 0), delivery_fee: int(b.delivery_fee), event_date: dateOk(b.event_date), event_time: cut(b.event_time, 30), comment: cut(b.comment, 600), note: cut(b.note, 1000), items: JSON.stringify(items),
    };
    const t = nowIso();
    const r = await D.prepare(`INSERT INTO orders (num, created_at, updated_at, source, status, name, phone, msgr, how, town, addr, pay, sum, delivery_fee, event_date, event_time, comment, note, items)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(row.num, t, t, row.source, row.status, row.name, row.phone, row.msgr, row.how, row.town, row.addr, row.pay, row.sum, row.delivery_fee, row.event_date, row.event_time, row.comment, row.note, row.items).run();
    const id = r.meta.last_row_id;
    await upsertCustomer(D, phone, name);
    await logOrder(D, id, me.who, 'Заказ добавлен вручную (' + (SOURCES[row.source] || row.source) + ')');
    if (b.notify !== false && env.TG_TOKEN && env.TG_CHAT_ID) {
      const j = await tgApi(env, 'sendMessage', { chat_id: env.TG_CHAT_ID, text: orderTelegram(row, url.origin + '/').join('\n'), parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: tgMarkup(row.status) });
      if (j.ok) await D.prepare('UPDATE orders SET tg_chat = ?, tg_msg = ?, tg_text = ?, tg_entities = ? WHERE id = ?').bind(String(j.result.chat.id), j.result.message_id, j.result.text || '', JSON.stringify(j.result.entities || []), id).run();
    }
    return json({ ok: true, id });
  }
  let m = path.match(/^orders\/(\d+)$/);
  if (m) {
    const id = +m[1];
    const o = await D.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
    if (!o) return json({ ok: false, error: 'not_found' }, 404);
    if (method === 'GET') {
      const log = await all('SELECT at, who, text FROM order_log WHERE order_id = ? ORDER BY id', id);
      const prev = await D.prepare('SELECT COUNT(*) n FROM orders WHERE phone = ? AND id != ?').bind(o.phone, id).first();
      delete o.tg_text; delete o.tg_entities;
      return json({ ok: true, order: o, log, other_orders: prev.n });
    }
    if (method === 'PATCH') {
      const b = await body(), set = [], a = [], changes = [];
      const F = { name: v => cut(v, 80), phone: normPhone, how: v => v === 'pickup' ? 'pickup' : 'delivery', town: v => cut(v, 60), addr: v => cut(v, 200), pay: v => v === 'card' ? 'card' : 'cash', sum: int, delivery_fee: int, event_date: dateOk, event_time: v => cut(v, 30), note: v => cut(v, 1000), comment: v => cut(v, 600) };
      const NAMES = { name: 'имя', phone: 'телефон', how: 'получение', town: 'город', addr: 'адрес', pay: 'оплата', sum: 'сумма', delivery_fee: 'доставка', event_date: 'дата', event_time: 'время', note: 'заметка', comment: 'комментарий' };
      for (const k in F) if (k in b) { const v = F[k](b[k]); if (String(v ?? '') !== String(o[k] ?? '')) { set.push(k + ' = ?'); a.push(v); changes.push(NAMES[k]); o[k] = v; } }
      let stChanged = false;
      if (b.status && STATUS[b.status] && b.status !== o.status) { set.push('status = ?'); a.push(b.status); o.status = b.status; stChanged = true; }
      if (!set.length) return json({ ok: true, order: o });
      set.push('updated_at = ?'); a.push(nowIso());
      await D.prepare(`UPDATE orders SET ${set.join(', ')} WHERE id = ?`).bind(...a, id).run();
      if (stChanged) await logOrder(D, id, me.who, 'Статус: ' + STATUS[o.status]);
      if (changes.length) await logOrder(D, id, me.who, 'Изменено: ' + changes.join(', '));
      if (stChanged) await syncTelegram(env, o, me.who);
      delete o.tg_text; delete o.tg_entities;
      return json({ ok: true, order: o });
    }
  }

  // ---- клиенты
  if (path === 'customers' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim();
    const w = q ? 'WHERE c.name LIKE ?1 OR c.phone LIKE ?2' : '';
    const st = D.prepare(`SELECT c.phone, c.name, c.note, c.created_at,
        (SELECT COUNT(*) FROM orders o WHERE o.phone = c.phone AND o.status != 'cancel') orders,
        (SELECT COALESCE(SUM(o.sum),0) FROM orders o WHERE o.phone = c.phone AND o.status = 'done') spent,
        (SELECT MAX(COALESCE(NULLIF(o.event_date,''), substr(o.created_at,1,10))) FROM orders o WHERE o.phone = c.phone) last
      FROM customers c ${w} ORDER BY last DESC, c.created_at DESC LIMIT 300`);
    const rows = (await (q ? st.bind('%' + q + '%', '%' + q.replace(/\D/g, '') + '%') : st).all()).results || [];
    return json({ ok: true, customers: rows });
  }
  m = path.match(/^customers\/(.+)$/);
  if (m) {
    const phone = normPhone(decodeURIComponent(m[1]));
    if (method === 'PATCH') { const b = await body(); await D.prepare('UPDATE customers SET note = ?, name = COALESCE(NULLIF(?, \'\'), name), updated_at = ? WHERE phone = ?').bind(cut(b.note, 2000), cut(b.name || '', 80), nowIso(), phone).run(); }
    const c = await D.prepare('SELECT * FROM customers WHERE phone = ?').bind(phone).first();
    if (!c) return json({ ok: false, error: 'not_found' }, 404);
    const orders = await all('SELECT id, num, created_at, source, status, sum, event_date, event_time, items FROM orders WHERE phone = ? ORDER BY id DESC', phone);
    const messages = await all('SELECT id, created_at, text, done FROM messages WHERE phone = ? ORDER BY id DESC', phone);
    return json({ ok: true, customer: c, orders, messages });
  }

  // ---- статистика
  if (path === 'report') {
    const from = dateOk(url.searchParams.get('from')), to = dateOk(url.searchParams.get('to'));
    if (!from || !to) return json({ ok: false, error: 'period' }, 400);
    const DAY = "COALESCE(NULLIF(event_date,''), substr(created_at,1,10))";
    const orders = await all(`SELECT id, status, source, phone, sum, delivery_fee, items, ${DAY} d, substr(created_at,1,10) c FROM orders WHERE ${DAY} BETWEEN ? AND ?`, from, to);
    const evs = await all('SELECT day, type, pid, n FROM ev_daily WHERE day BETWEEN ? AND ?', from, to);
    const siteOrders = await D.prepare("SELECT COUNT(*) n FROM orders WHERE source = 'site' AND substr(created_at,1,10) BETWEEN ? AND ?").bind(from, to).first();
    const prods = await all('SELECT id, name, cat, photo FROM products');
    // повторные клиенты: у кого в периоде есть заказ и был хотя бы один заказ раньше
    const phones = [...new Set(orders.filter(o => o.status !== 'cancel').map(o => o.phone))];
    let repeat = 0;
    for (let i = 0; i < phones.length; i += 50) {
      const chunk = phones.slice(i, i + 50);
      const r = await D.prepare(`SELECT COUNT(DISTINCT phone) n FROM orders WHERE status != 'cancel' AND phone IN (${chunk.map(() => '?').join(',')}) AND ${DAY} < ?`).bind(...chunk, from).first();
      repeat += r.n;
    }
    return json({ ok: true, orders: orders.map(o => ({ ...o, items: (() => { try { return JSON.parse(o.items || '[]'); } catch (e) { return []; } })() })), events: evs, site_orders: siteOrders.n, products: prods, cats: CATS, clients: phones.length, repeat });
  }

  // ---- каталог
  if (path === 'products' && method === 'GET') {
    await seedCatalog(D, env, url.origin);
    const rows = await all('SELECT * FROM products ORDER BY active DESC, pop DESC, created_at DESC');
    return json({ ok: true, products: rows.map(productOut), cats: CATS });
  }
  const prodFields = b => {
    const o = {};
    if ('name' in b) o.name = cut(b.name, 120).trim();
    if ('sub' in b) o.sub = cut(b.sub, 200).trim();
    if ('price' in b) o.price = int(b.price) || 0;
    if ('cat' in b) o.cat = CATS[b.cat] ? b.cat : 'birthday';
    if ('cats' in b) o.cats = JSON.stringify((Array.isArray(b.cats) ? b.cats : []).filter(c => CATS[c]).slice(0, 6));
    if ('items' in b) o.items = JSON.stringify((Array.isArray(b.items) ? b.items : String(b.items || '').split('\n')).map(x => cut(String(x).trim(), 120)).filter(Boolean).slice(0, 20));
    if ('photo' in b) o.photo = /^(img\/[\w.-]+|\/api\/img\/[\w/.-]+)$/.test(String(b.photo || '')) ? String(b.photo) : '';
    if ('wish' in b) o.wish = b.wish ? 1 : 0;
    if ('wph' in b) o.wph = cut(b.wph, 120);
    if ('recolor' in b) o.recolor = b.recolor ? 1 : 0;
    if ('badge' in b) o.badge = ['hit', 'new'].includes(b.badge) ? b.badge : '';
    if ('active' in b) o.active = b.active ? 1 : 0;
    if ('pop' in b) o.pop = Math.round(Number(b.pop) || 0);
    return o;
  };
  if (path === 'products' && method === 'POST') {
    await seedCatalog(D, env, url.origin);
    const b = await body(), o = prodFields(b);
    if (!o.name) return json({ ok: false, error: 'Укажите название' }, 400);
    if (!o.price) return json({ ok: false, error: 'Укажите цену' }, 400);
    if (!o.photo) return json({ ok: false, error: 'Добавьте фото' }, 400);
    const mx = await D.prepare("SELECT COALESCE(MAX(pop), 0) m FROM products WHERE badge != 'hit'").first();
    const id = 'c-' + Date.now().toString(36), t = nowIso();
    const row = Object.assign({ cat: 'birthday', cats: '[]', sub: '', items: '[]', wish: 0, wph: '', recolor: 1, badge: '', active: 1, pop: Math.min(99, (mx.m | 0) + 1) }, o);
    await D.prepare(`INSERT INTO products (id, cat, cats, name, sub, price, items, photo, wish, wph, recolor, badge, pop, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id, row.cat, row.cats, row.name, row.sub, row.price, row.items, row.photo, row.wish, row.wph, row.recolor, row.badge, row.pop, row.active, t, t).run();
    return json({ ok: true, id });
  }
  m = path.match(/^products\/([\w-]+)$/);
  if (m) {
    const p = await D.prepare('SELECT * FROM products WHERE id = ?').bind(m[1]).first();
    if (!p) return json({ ok: false, error: 'not_found' }, 404);
    if (method === 'DELETE') { await D.prepare('DELETE FROM products WHERE id = ?').bind(m[1]).run(); return json({ ok: true }); }
    if (method === 'PATCH') {
      const o = prodFields(await body());
      if ('name' in o && !o.name) return json({ ok: false, error: 'Укажите название' }, 400);
      const k = Object.keys(o);
      if (k.length) await D.prepare(`UPDATE products SET ${k.map(x => x + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`).bind(...k.map(x => o[x]), nowIso(), m[1]).run();
      return json({ ok: true, product: productOut(await D.prepare('SELECT * FROM products WHERE id = ?').bind(m[1]).first()) });
    }
    return json({ ok: true, product: productOut(p) });
  }
  // ---- вырезание фона на сервере: Cloudflare Images, segment=foreground (BiRefNet). Пиксели композиции не перерисовываются.
  if (path === 'bg' && method === 'POST') {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (!(buf[0] === 0xFF && buf[1] === 0xD8) || buf.length > 4000000) return json({ ok: false, error: 'Нужен JPG до 4 МБ' }, 400);
    const errs = [];
    const png = (body) => new Response(body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } });
    // 1) Images binding
    if (env.IMAGES) {
      try {
        const out = await env.IMAGES.input(new Blob([buf]).stream()).transform({ segment: 'foreground' }).output({ format: 'image/png' });
        return png(out.image());
      } catch (e) { errs.push('binding: ' + (e && e.message || e)); }
    } else errs.push('binding: нет IMAGES');
    // 2) cf.image подзапрос к временной копии фото
    try {
      const key = 'tmp/' + crypto.randomUUID() + '.jpg';
      await D.prepare('INSERT INTO images (key, type, data, created_at) VALUES (?, ?, ?, ?)').bind(key, 'image/jpeg', buf, nowIso()).run();
      try {
        const r = await fetch(url.origin + '/api/img/' + key, { cf: { image: { segment: 'foreground', format: 'png' } } });
        const ct = r.headers.get('Content-Type') || '';
        if (r.ok && ct.includes('png')) return png(r.body);
        errs.push('cf.image: ' + r.status + ' ' + (r.headers.get('Cf-Resized') || ct));
      } finally { await D.prepare('DELETE FROM images WHERE key = ?').bind(key).run(); }
    } catch (e) { errs.push('cf.image: ' + (e && e.message || e)); }
    return json({ ok: false, error: errs.join(' | ') }, 502);
  }

  // ---- замена фона генеративной моделью FLUX.2 [klein] 4B (Cloudflare Workers AI)
  if (path === 'flux' && method === 'POST') {
    if (!env.AI) return json({ ok: false, error: 'нет подключения Workers AI (AI)' }, 503);
    const buf = new Uint8Array(await request.arrayBuffer());
    if (!(buf[0] === 0xFF && buf[1] === 0xD8) || buf.length > 1500000) return json({ ok: false, error: 'Нужен JPG до 1,5 МБ' }, 400);
    const form = new FormData();
    form.append('prompt', FLUX_PROMPT);
    form.append('input_image_0', new Blob([buf], { type: 'image/jpeg' }));
    form.append('width', '928'); form.append('height', '1024');
    const fr = new Response(form);
    let out;
    try { out = await env.AI.run('@cf/black-forest-labs/flux-2-klein-4b', { multipart: { body: fr.body, contentType: fr.headers.get('content-type') } }); }
    catch (e) { return json({ ok: false, error: 'ai: ' + (e && e.message || e) }, 502); }
    const b64 = out && (out.image || (out.result && out.result.image));
    if (!b64) return json({ ok: false, error: 'ai: пустой ответ ' + JSON.stringify(out).slice(0, 160) }, 502);
    const bin = atob(String(b64).replace(/^data:[^,]+,/, '')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const ct = u[0] === 0x89 ? 'image/png' : u[0] === 0xFF ? 'image/jpeg' : 'image/webp';
    return new Response(u, { headers: { 'Content-Type': ct, 'Cache-Control': 'no-store' } });
  }

  // ---- замена фона через Pollinations.ai (сторонний сервис; нужен ключ POLLINATIONS_KEY из enter.pollinations.ai)
  if (path === 'pollinations' && method === 'POST') {
    const key = (env.POLLINATIONS_KEY || '').trim();
    if (!key) return json({ ok: false, error: 'не задан ключ POLLINATIONS_KEY в настройках Cloudflare' }, 503);
    const buf = new Uint8Array(await request.arrayBuffer());
    if (!(buf[0] === 0xFF && buf[1] === 0xD8) || buf.length > 3000000) return json({ ok: false, error: 'Нужен JPG до 3 МБ' }, 400);
    const want = (url.searchParams.get('model') || '').replace(/[^a-z0-9-]/gi, '');
    const models = want ? [want] : (env.POLLINATIONS_MODELS || 'nanobanana,gptimage,kontext').split(',').map(x => x.trim()).filter(Boolean);
    const tmp = 'tmp/' + crypto.randomUUID() + '.jpg';
    await D.prepare('INSERT INTO images (key, type, data, created_at) VALUES (?, ?, ?, ?)').bind(tmp, 'image/jpeg', buf, nowIso()).run();
    const errs = [];
    try {
      for (const m of models) {
        const q = new URLSearchParams({ model: m, image: url.origin + '/api/img/' + tmp, width: '928', height: '1024', nologo: 'true', private: 'true', safe: 'false', seed: String(Math.floor(Math.random() * 1e6)) });
        let r;
        try { r = await fetch('https://gen.pollinations.ai/image/' + encodeURIComponent(POLL_PROMPT) + '?' + q, { headers: { Authorization: 'Bearer ' + key } }); }
        catch (e) { errs.push(m + ': ' + (e && e.message || e)); continue; }
        const ct = r.headers.get('Content-Type') || '';
        if (r.ok && ct.startsWith('image/')) return new Response(r.body, { headers: { 'Content-Type': ct, 'Cache-Control': 'no-store', 'X-Model': m } });
        let t = ''; try { t = (await r.text()).slice(0, 160); } catch (e) { }
        errs.push(m + ': ' + r.status + ' ' + t.replace(/\s+/g, ' '));
      }
    } finally { await D.prepare('DELETE FROM images WHERE key = ?').bind(tmp).run(); }
    return json({ ok: false, error: errs.join(' | ') }, 502);
  }

  if (path === 'upload' && method === 'POST') {
    const type = (request.headers.get('Content-Type') || '').split(';')[0];
    const buf = new Uint8Array(await request.arrayBuffer());
    const isWebp = buf.length > 12 && String.fromCharCode(...buf.slice(0, 4)) === 'RIFF' && String.fromCharCode(...buf.slice(8, 12)) === 'WEBP';
    const isJpg = buf[0] === 0xFF && buf[1] === 0xD8;
    if (!(isWebp || isJpg) || buf.length > 1800000) return json({ ok: false, error: 'Нужна картинка до 1,8 МБ' }, 400);
    const ext = isWebp ? 'webp' : 'jpg', key = 'p/' + Date.now().toString(36) + '-' + crypto.randomUUID().slice(0, 8) + '.' + ext;
    await D.prepare('INSERT INTO images (key, type, data, created_at) VALUES (?, ?, ?, ?)').bind(key, isWebp ? 'image/webp' : 'image/jpeg', buf, nowIso()).run();
    return json({ ok: true, url: '/api/img/' + key });
  }

  // ---- сообщения с сайта
  if (path === 'messages' && method === 'GET') {
    const rows = await all('SELECT * FROM messages ORDER BY done, id DESC LIMIT 200');
    return json({ ok: true, messages: rows });
  }
  m = path.match(/^messages\/(\d+)$/);
  if (m && method === 'PATCH') {
    const b = await body();
    await D.prepare('UPDATE messages SET done = ?, done_at = ? WHERE id = ?').bind(b.done ? 1 : 0, b.done ? nowIso() : null, +m[1]).run();
    return json({ ok: true });
  }

  return json({ ok: false, error: 'not_found' }, 404);
}
